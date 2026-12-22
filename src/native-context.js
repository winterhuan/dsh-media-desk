/** Creative preset context consumes the single Host service and actual Agent association. */
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { skillEntry, skillInstructions, skillRoot } from './skill-driver.js'

export const inject = ['mediaDesk', 'systemPrompt', 'tools']

/**
 * Add bounded ownership and Wiki instructions to the creative Agent's runtime context.
 * @param {object} ctx - Creative preset scope, with the already initialized Host service.
 * @returns {void}
 */
export function apply(ctx) {
  ctx.plugin(skillFilesystem, { providerName: 'media-desk-bundled', includeDefaultRoots: false, customSkillDirs: [skillRoot], watch: false })
  ctx.systemPrompt.context({ name: 'media-desk:skill', order: 59, required: true, interpolate: false,
    text: `Media Desk is driven by the bundled skill at ${skillEntry}.\n${skillInstructions()}` })
  const work = ctx.mediaDesk.nativeWork
  work.attach(ctx)
  const parse = (value, limit, fieldName) => {
    if (typeof value === 'string') {
      if (value.length > limit) throw new Error(`${fieldName} exceeds its size limit (${limit} characters)`)
      try {
        return JSON.parse(value)
      } catch (error) {
        throw new Error(`Invalid JSON in ${fieldName}: ${error.message}`)
      }
    }
    if (value && typeof value === 'object') {
      if (JSON.stringify(value).length > limit) throw new Error(`${fieldName} exceeds its size limit (${limit} characters)`)
      return value
    }
    throw new Error(`${fieldName} must be a JSON string or object/array`)
  }
  const register = (name, description, parameters, execute) => ctx.tools.register(defineTool({
    name, description, parameters,
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => JSON.parse(JSON.stringify(await execute(args, exec))),
    presentCall: () => ({ card: 'generic', title: name.replaceAll('_', ' '), kind: 'other' }),
  }))
  register('media_desk_read', 'Read the current registered work, writing preferences, materials or metrics and the owned production request. Responses within the limit return content directly; larger responses return paged JSON text with a continuation offset.', {
    kind: { type: 'string', enum: ['work', 'preferences', 'materials', 'metrics'], description: 'preferences returns the global style/rule catalog with current versions and status, excluding author samples. Work Sessions read selected or stage-frozen writing preferences. metrics is available globally; itemId is the associated work id, or null when unassociated. Unassociated metrics cannot support claims about a specific work.' },
    id: { oneOf: [{ type: 'string' }, { type: 'null' }], description: 'Omit id or pass null or "" for the bound work, the global work list, or other kinds. To select a work globally, use an id from that list. Stage and association ids are not work ids.' },
    offset: { type: 'integer', description: 'Character offset in the complete JSON text, defaults to 0.' },
    limit: { type: 'integer', description: 'JSON text characters to return, 1–20000, defaults to 12000.' },
  }, (args, exec) => work.read(exec, args))
  register('media_desk_validate', 'Check a Notes file’s format and identity, including new writing rule proposals. Returns valid or repair errors without changing files, snapshots, index, state or receipts.', {
    file_path: { type: 'string', required: true, description: 'Absolute path of the edited work, material or preference file. A work Session checks its own work and material; the global assistant also checks writing preferences and new proposals under notes/preferences/rules. Historical snapshots are not editable files.' },
  }, (args, exec) => work.validate(exec, args))
  register('media_desk_edit', 'Change workflow state, scheduling, metrics or production descriptions and return save receipts. Edit registered Markdown with native file tools, then media_desk_validate. Accept production with media_desk_complete. Writing rules require user review.', {
    operations: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'object', additionalProperties: true } }], required: true, description: 'JSON array of 1–24 workflow operations, maximum 200000 characters: update_item for operational fields, per-work styleId, captureStatus/captureError and reviewPath, schedule_item, set_status, save_draft, update_production, delete_item, revise_production; global assistant also supports add_item, add_skill, update_skill, delete_skill, add_style, update_style, delete_style, set_style, add_metric, update_metric, delete_metric (id for edits/deletes, platform, itemId?, date?, note?, nonnegative integer views/likes/comments/shares/saves, cumulative true for work totals), add/update/delete_person, add/update/delete_angle. add_skill: name, rule, evidence, scope, optional before, after, relatedRuleId; status proposed for user review. revise_production: id, attemptId from production, revision {coverText, cover{prompt}, images[{no,caption,prompt}], shots[{no,shot,visual,voice,seconds,prompt}]}. Numbers are 1-based; seconds 1–60; up to 8 images and 24 shots. CoverText/caption/shot/visual/voice/prompt limits are 24/40/12/200/200/1200 characters. Returns redrawTargets for explicit media_desk_produce redraw. Other fields match media_desk_read.' },
    expectedContent: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], description: 'JSON object mapping work identities to their current content versions from media_desk_read. Required for edits to a registered work.' },
    expectedPreferences: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], description: 'JSON object mapping style:<id> or rule:<id> to its content version from media_desk_read preferences. Required for updating or deleting registered preferences.' },
    resultId: { type: 'string', description: 'Optional stable operation identity, at most 100 characters. Reuse it with identical arguments to recover the existing receipt.' },
  }, (args, exec) => work.edit(exec, { ...args, operations: parse(args.operations, 200000, 'operations'), expectedContent: args.expectedContent ? parse(args.expectedContent, 20000, 'expectedContent') : {}, expectedPreferences: args.expectedPreferences ? parse(args.expectedPreferences, 20000, 'expectedPreferences') : {} }))
  register('media_desk_produce', 'Start a production attempt, redraw one image or cancel owned production. The Host retains accepted work and returns immediately after admission.', {
    action: { type: 'string', required: true, enum: ['start', 'redraw', 'cancel'] },
    id: { type: 'string', required: true, description: 'Work identity owned by this Session, or selected by the global assistant.' },
    format: { type: 'string', enum: ['script', 'article'], description: 'For start: spoken script or prose article. Omit to reuse the previous attempt format, initially script.' },
    withImages: { type: 'boolean', description: 'For start: false skips automatic image generation and keeps descriptions for later redraw. Omit to reuse the previous choice, initially the saved image default.' },
    target: { type: 'string', description: 'Required for redraw: cover, image:0 through image:7, or shot:0 through shot:23.' },
  }, async (args, exec) => {
    const { association, state } = await work.actor(exec, true)
    if (association.workId !== null && association.workId !== args.id) throw new Error('This Session owns another work')
    if (!state.items.some(row => row.id === args.id)) throw new Error('Work not found')
    if (args.action === 'start') return { started: await ctx.mediaDesk.producer.start(args.id, { format: args.format, withImages: args.withImages }) }
    if (args.action === 'redraw') { await ctx.mediaDesk.producer.regenerate(args.id, args.target); return { admitted: true } }
    // A tool cannot await quiescence of the Agent currently executing it.
    await ctx.mediaDesk.producer.invalidate(args.id)
    await work.cancel(args.id, { wait: false })
    return { cancelled: true }
  })
  register('media_desk_complete', 'Accept a saved manuscript and schedule its selected media. The exact file version is accepted immediately; retries return the existing receipt. Save and validate the file first.', {
    requestId: { type: 'string', required: true, description: 'Production identity returned by media_desk_read stage.id.' },
    expectedContent: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], required: true, description: 'JSON map from work id to saved content version, obtained after writing the file.' },
    plan: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], required: true, description: 'JSON: title, coverText, cover prompt, facts[], outline[], characters, images[{caption,anchor,prompt}], shots[{shot,visual,voice,seconds,prompt}]. Use only needed media, at most 8 illustrations and 24 shots. Articles usually have no shots.' },
    result: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], required: true, description: 'JSON: sources[{title,reference,date,limitations,url?}], ruleChecks[{id,status,reason}]. Sources must match the saved file. Check every frozen rule with pass or not-applicable and a concrete reason. No article field.' },
  }, (args, exec) => work.completeFile(exec, { requestId: args.requestId, expectedContent: parse(args.expectedContent, 20000, 'expectedContent'), plan: parse(args.plan, 200000, 'plan'), result: parse(args.result, 200000, 'result') }))
  register('media_desk_submit_result', 'Resume a legacy structured stage only when media_desk_read returns kind plan, article, style or rules. New production uses media_desk_complete. Legacy acceptance requires the owned turn to finish successfully.', {
    stageId: { type: 'string', required: true, description: 'Current owned stage identity from media_desk_read.' },
    result: { oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }], required: true, description: 'JSON object, at most 200000 characters. plan: title, coverText, facts[], outline[], cover (nonempty image-prompt string), characters, images[{caption,anchor,prompt}], shots[{shot,visual,voice,seconds,prompt}], sources[]. facts: at most 8; outline: at most 6; images and shots: exactly stage.settings.imageCount and stage.settings.shotCount, even when imageReady is false; article: article, sources[], ruleChecks[{id,status,reason}] for every frozen writing rule, status pass or not-applicable, reason a concrete passage or scope explanation; fix violations before submitting. style: name, summary, tone, sentences, opening, structure, logic, story, flow, words[], avoid[], samples[]; rules: ruleFiles[{id,sha256}] from directly written, validated proposal files and pendingReview[string] for unconfirmed suggestions, each at most 24. Each source has title, reference, date and limitations.' },
  }, (args, exec) => work.submit(exec, { stageId: args.stageId, result: parse(args.result, 200000, 'result') }))
  ctx.systemPrompt.context({
    name: 'media-desk:association', order: 60, required: true, interpolate: false,
    text: ({ agent }) => {
      if (!agent) return ''
      try {
        const association = ctx.mediaDesk.nativeSessions.requireAssociation(agent)
        const wikiCommand = process.platform === 'win32'
          ? '$env:WIKI_PATH = $env:DSH_MEDIA_DESK_WIKI_PATH' : 'WIKI_PATH="$DSH_MEDIA_DESK_WIKI_PATH"'
        return 'Media Desk association: ' + JSON.stringify({
          workId: association.workId, wikiRoot: association.wikiRoot, notesRoot: association.notesRoot,
        }) + '\nUse the effective llm-wiki skill to search relevant summaries, read selected full pages and check sources. '
          + 'Use absolute paths under the bound Wiki. For skill Shell commands set ' + wikiCommand + ' explicitly. '
          + 'Keep source dates and uncertainty. Knowledge summaries supply facts; only selected author samples supply personal writing style. '
          + 'For writing-rule learning, read existing preferences and the selected work’s fixed AI original and current body. User-supplied edit feedback is optional; do not search the Wiki for a missing edit-summary document or make it a prerequisite. Compare available text, distinguish pending suggestions, and save supported proposals for user review. '
          + 'Read-only requests forbid material and knowledge writes. '
          + 'For ordinary file edits, read the registered path at content.notesRoot/content.relativePath, then use edit or write directly. '
          + 'Preserve the YAML metadata, registered id and language; when updating Wiki sources in frontmatter, keep wikiLinks synced as "[[path-without-md|Title]]" entries; keep historical snapshots unchanged. Validate the saved file with media_desk_validate and repair any errors before reporting completion. '
          + 'The workbench reads file changes on refresh; validation only checks format. Respect the bound work and reread selected passages before editing.'
          + '\nStart with media_desk_read({kind: "work"}); omit id to read this Session’s work or the global work list. File read uses 1-based line offsets and limit <= 2000 lines; media_desk_read uses character offsets and limits. Load the relevant skill reference for this task. Complete file-based production with media_desk_complete; ordinary edits only need validation. '
          + 'Do not interpret streaming prose or a candidate acknowledgement as an accepted work. Report unresolved source evidence and tool failures plainly.'
      } catch (error) {
        return 'Media Desk association unavailable: ' + error.message + ' Business writes are unavailable.'
      }
    },
  })
}
