---
description: "Capture ideas, edit work Markdown in Wiki Notes, continue native conversations, produce scripts and images, and schedule posts in DeepSeek Harness."
kind: "package-bundle"
---

# @winterhuan/dsh-media-desk

English | [中文](README.zh.md)

## Summary

Capture ideas, edit registered work Markdown directly in Wiki Notes, produce scripts and storyboards, and arrange a publishing calendar from a DSH sidebar workbench. Each work and the global assistant can use a persistent native DSH conversation with the Media Desk creative preset. A global image skill handles generation through the selected service or compatible registered tool. Publishing remains manual.

## Table of Contents

- [Use this package](#use-this-package)
- [Development](#development)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Install the fixed Git release into a separate DSH `0.3.0-rc.2` Web profile and open the URL printed by DSH. The release includes the built browser entry:

```sh
dsh --profile media-desk-dev --from-default-profile web --dump-config
dsh plugin --profile media-desk-dev add github:winterhuan/dsh-media-desk#v2.7.0-winter.24
dsh --profile media-desk-dev --port 0 --no-open
```

Open Media Desk in the sidebar. The package includes its Host entry and browser bundle. The upstream npm package and this fork share panel IDs, routes and data; enable only one in a profile. Workbench state and settings stay under `<DSH_HOME>/media-desk/`, with `~/.dsh` as the default home; registered work text lives in Wiki Notes. The [user guide](GUIDE.md) explains the five views, native input, images, recovery and file export.

The workbench also registers an optional better-sidebar tab. The header and settings show this fork’s published Git version: successful checks are cached for one hour, failed checks can retry after 30 seconds, and updates are never installed automatically. The local [market index](index.json) contains fixed Git releases; `pnpm run index` regenerates it from the matching existing release tag. The [upstream introduction](site/index.html) documents the original project and links back to this fork.

<a id="shared-skill"></a>
### Shared Media Desk skill

The [Media Desk skill](skills/media-desk/SKILL.md) organizes collecting material, research, planning, drafting, editing, visual assets, scheduling and review around the same work. The same Agent loads task references, llm-wiki and the selected writing skill as needed; research, writing and selected media proceed continuously. The Agent edits content files directly; execution environments do not define separate editorial workflows.

The same npm package provides the `media-desk` CLI. `read` reports registration and current file bytes; `validate` checks identity, format and optional expected fingerprints. Neither command writes content, snapshots, index or receipts. The Agent repairs files and validates again. In a package checkout, start with:

```sh
node scripts/media-desk-read.mjs --help
```

The plugin projects valid changes to registered files when it reads them and automatically registers valid new files in `notes/preferences/rules/` as proposals. The CLI reads unregistered proposals without writing registration data. Enabling requires user review; registration of other new content, metrics, scheduling and media acceptance remain plugin-owned. The [file and CLI reference](skills/media-desk/references/runtime.md) defines the format, duplicates, invalid files, deletion and current limits.

<a id="global-image-skill"></a>
### Global image skill

The separate [image-generation skill](skills/image-generation/SKILL.md) handles channel selection, generation, editing and visual inspection for any project. Link `skills/image-generation` into the assistant's global skill directory. Its HTTP scripts use only Node standard libraries; the entire skill directory can run outside this package. Built-in Codex and explicitly selected Lupi requests use their installed skills. The [HTTP reference](skills/image-generation/references/http.md) defines independent configuration, execution and receipts.

Media Desk supplies cover, illustration and storyboard briefs and registers returned files. Plugin background workers call the same skill's HTTP or DSH-tool scripts with existing image settings; each image does not start a model turn to interpret the skill. Session orchestration, rate-limit scheduling, media acceptance and save recovery remain in the plugin. Independent generation defaults to IMAGE_URL and IMAGE_API_KEY from the user’s global `.env`, with project or caller-supplied overrides; see the HTTP reference for precedence. Installing the skill does not migrate credentials.

<a id="native-conversations"></a>
### Native conversations

The **Workbench assistant** handles global discovery, styles and reviews; **Work assistant · title** handles its bound work. They share Wiki files and retain separate conversations. The embedded assistant renders the ordinary DSH conversation with native input, model selection, tool history, questions and approvals. The **Full chat** entry (and its top-bar icon) opens that same Session full-screen in the workspace. A new work Session uses the work's title; the global Session has a separate assistant title. Starting a new conversation stops active work and preserves settled scripts and media. Native renames are preserved. Closing the workbench or restarting DSH preserves the associated Session; reopen it from the workbench or native workspace tree.

In **Insights**, paste raw analytics or comments for the Workbench assistant to match to works. The assistant asks about ambiguous matches. Only the latest numeric cumulative snapshot counts per work and platform. Adding a comment preserves that snapshot. Reviews compare manuscript text outside generated Wiki blocks and save reports under `notes/reviews/`. From a report, request new ideas with linked sources or review proposed Wiki changes and evidence before approving a write.

A new association uses the existing `WIKI_PATH` directory, or `~/wiki` when unset. Host configuration `wikiPath` overrides that choice. The Wiki determines the workspace and `<Wiki>/notes` root; a registered work uses its saved Wiki even for its first Session. Saved work and Session roots survive an environment change, including a symlinked Notes directory. Missing saved Wiki directories are not rebuilt. Changing the native workspace or preset requires restoring the bound Wiki and Media Desk preset before opening it from the workbench again.

New Sessions use the DSH default model; legacy workbench model overrides are removed from settings. Existing Sessions retain their native model selection, and native model changes apply to the next unprepared step. Binding can complete with an unavailable model; production asks you to select an available native model before retrying. Missing native services, preset or Wiki cause an explicit failure; existing associations remain available for inspection. Keep the same DSH home and restore the required profile components to continue an existing conversation.

<a id="notes-work-files"></a>
### Notes work files

New works use `notes/works/<title>.md`; duplicate titles receive a short identity suffix. The file metadata retains the language, including `und` when unknown. The **Body** tile reads and edits that registered Markdown directly, including before production. Use **Edit**, then **Save**; the tile shows the relative file path and content version. Saving a draft or accepting production text selects it as the same current body. Inactive drafts and fixed AI originals use the hidden `notes/.media-desk/history/<work-id>/` directory. History retains the current manuscript, the fixed AI original of this production and the manuscript preceding regeneration. Saved languages, inactive formats, cited evidence and unresolved recovery remain available; global undo is retired. Identical frozen snapshots share a file; publication copies expire after acceptance.

For ordinary writing edits, the Agent reads the registered file, then uses native `edit` or `write` directly. `media_desk_validate` checks the saved file’s format and registered identity without changing text, snapshots, index, Store or receipts. The next workbench read adopts valid file changes and updates versions, history and navigation. Direct edits take effect immediately, survive a stopped or failed turn, and have no business save receipt or workbench undo entry. Repair invalid YAML in the file before continuing. Production accepts the actual saved bytes through `media_desk_complete`; a failed final chat reply cannot reverse acceptance. Legacy stage candidates remain recoverable.

Link capture immediately asks llm-wiki to save sources in the bound Wiki; source-only ingestion is valid. Failures preserve the link and notes for retry. Existing collected materials remain in `notes/materials/*.md`. Their metadata records the source, collection date, stable external identity, material type and whether the text is complete or an excerpt. An imported item used as a work retains its collected source separately from its editable work body. Only material selected while creating a custom style supplies personal-style evidence. Custom styles, writing rules and personal voice use `notes/preferences/styles/*.md`, `notes/preferences/rules/*.md` and `notes/preferences/voice.md`. Built-in style presets remain package files.

Store keeps Notes references, rule activation and structured production metadata instead of editable text copies. Reads and edits project the current Notes bytes. A production attempt records fixed snapshots of the work-selected custom style (or the default), active rules and personal voice, so later external edits do not change that attempt's inputs. After explicit export, the `media-desk-voice` skill follows accepted changes to the active custom style and rules. Pending saves retain the accepted preference text; disabling or deleting a rule removes it from the export.

For an existing work, choose **Register work file** and explicitly select a `works/*.md` path relative to its Notes directory. A saved Session's Wiki takes precedence over the current default. Prepare the file with the Work ID shown by the form and its declared language:

```markdown
---
format: 1
kind: work
id: <work-id>
title: A work
createdAt: 2026-11-01T12:00:00Z
updatedAt: 2026-11-04T12:00:00Z
language: en
tags: []
sources: []
---

Editable Markdown body.
```

Only registered work files become managed works. `notes/index.md` receives this data directory's navigation block; unrelated prose, links and notes remain intact. Editing the title does not rename the file. External byte changes are checked on reads and before edits or model-text acceptance, even when mtime is unchanged. Focused works refresh automatically. A stale save keeps the editor draft visible; **Cancel edits and reread** returns to the latest file. Missing, renamed or invalid files show a repair state. **Relink work file** accepts only a regular file in the owned Notes `works` directory with the same Work ID and language; it does not reconstruct the body.

Each Host holds cooperative locks on its canonical data directory and every saved or selected Notes root before initializing Store, Settings or Notes. Another Host sharing either directory stays unavailable without initializing content; other plugins remain usable. Normal plugin disable cancels owned work, waits for its writes and external cleanup, then releases ownership. Stop old releases before using this storage layout: they do not participate in these locks.

Use **Recover saves and migrate** in the workbench header to move legacy work, saved language versions, collected material and editable writing preferences to Notes after a verified backup. The migration removes their editable text from Store and `settings.json`; unrelated Wiki notes remain unchanged. The **Work language** selector switches among retained versions. Failed saves keep their candidates; retry returns the original acceptance receipt without generating again. Conflict review lets you retain the current body or select a preserved external version. Manuscript versions restore the original or preceding body; unfinished legacy undo saves retain their original recovery identity. See [Notes recovery](GUIDE.md#notes-recovery) for migration, repair and offline rollback.

<a id="development"></a>
## Development

Edit `plugins/dsh-media-desk` in the parent repository. Install dependencies from the frozen pnpm lockfile, check syntax, build the browser entry, and run the Host tests:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
```

For local development, install the built checkout with `dsh plugin --profile media-desk-dev add "link:$PWD"`, then restart the development process and hard-refresh the browser.

The upstream source is JavaScript. `typecheck` checks JavaScript syntax in `src`, `scripts`, `test` and `skills`; the build parses the browser JSX. These commands do not provide static type checking. Build output `dist/client.js` is committed for remote installation without lifecycle builds; regenerate it whenever browser source changes. The npm lockfile remains available for upstream development, while the parent uses pnpm.

The [native runtime fixture](test/fixtures/native-runtime.js) installs an isolated official Web profile and executes actual Loader, SessionController and tools against a temporary Wiki. Its model adapter controls only the external model response. The [skill instruction record](test/fixtures/llm-wiki.instructions.json) identifies the frozen `llm-wiki` instruction files; no personal Wiki pages are included.

[Notes storage tests](test/notes-storage.test.js) cover public reads, edits, registration, repair and saved-root binding. [Direct file tests](test/native-file-edits.test.js) check native read/edit/write, format repair, workbench refresh and validation without writes. [Recovery](test/notes-recovery.test.js), [legacy undo recovery](test/notes-undo.test.js) and [migration](test/notes-migration.test.js) verify retained files and receipts. [Ownership tests](test/write-ownership.test.js) use independent processes and held public Store operations to check contention, write drain and terminated-owner recovery.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[The bundle patch](cordis.patch.yml) activates the package Host and a dedicated creative preset. [The Host](src/host.js) authenticates `/media-desk` requests and serializes edits through [directory ownership](src/write-owner.js). [Notes](src/notes.js) projects registered works, materials and preferences into [Store](src/store.js) reads; durable rows retain references and operational state instead of editable text. [Native associations](src/native-sessions.js) persist actual controller identities, Wiki/Notes roots, DSH home, preset and initial model. DSH's SessionController owns live Agents; page navigation only changes Client subscriptions. [The browser entry](client/index.jsx) registers the sidebar panel and opens saved Sessions. [The producer](src/produce.js) preserves structured plans and fixed preference versions while using the registered body for accepted text.

[Saved writes](src/notes-writes.js) retain independent candidates, accepted preimages and displaced editor files before publication. Each save uses one atomically updated journal; older proposal-only records remain readable. One Store replacement accepts references, receipts and associated structured data; notifications follow. [Legacy inverse records](src/notes-undo.js) remain only for unfinished recovery; unreferenced private inverse files expire with their records, while [migration](src/notes-migration.js) verifies backups and keeps rollback evidence outside the Wiki.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Upstream project](https://github.com/woniuniuniu/dsh-media-desk) and [user guide](GUIDE.md).
- [DSH Creative workspace reference](https://github.com/winterhuan/dsh-creative/blob/develop/docs/developer/workspace.md) for submodule ownership and profile operations.
- [MIT license](LICENSE), including the upstream copyright notice.

<a id="model-experience"></a>
## Model Experience

### Native creative context

#### What the model sees

Native conversations receive a creative persona, bound work/global identity and Wiki paths, local instructions, current time and ordinary Session history through [the creative context](src/native-context.js). The preset provides file, search, Shell, skill, web, question, approval and compaction capabilities. The effective `llm-wiki` skill reads selected pages and dated sources; it does not inject the whole Wiki. Topic summaries supply facts; only selected author samples supply personal writing style. Coding, plugin management, scheduling, goals and delegation workflows are absent from this preset. Work-specific rule learning compares the saved body with fixed AI originals and optional edit feedback. A missing summary does not block comparison. Proposals retain evidence, scope, examples and related-rule references for review; duplicate rule text within the same scope is skipped. Production reads frozen preferences and requires a check for each enabled rule before accepting the body. The Host validates check coverage and fields; semantic compliance remains the writing assistant’s assessment.

#### Token effect

The shared skill entry is resident in creative context. Stages load the production or learning reference; other references are read on demand. Ordinary Session history, loaded skill instructions and selected file contents increase input tokens. Wiki research loads the relevant query instructions and matching pages rather than every page.

#### KV Cache effect

Native conversations use DSH's model adapter and cache behavior. Media Desk adds no cache configuration or hit guarantee.

### Creative business tools

#### What the model sees

`media_desk_produce` accepts a script/article format and an automatic-image choice when starting production. The Host freezes both for the attempt and exposes them through the owned stage. Text-only production retains image descriptions for explicit redraws. The native Agent reads bounded registered work, retained draft references, frozen writing preferences, selected materials and metrics through [business tools](src/native-context.js). Ordinary file edits use native file tools and the read-only `media_desk_validate` check. Business operations require actual Session ownership and current Notes versions; selected passages also retain their selection version. The `revise_production` operation in `media_desk_edit` requires the current attempt, revises the selected Notes text or bounded media descriptions, and returns targets for explicit `media_desk_produce` redraw. Reusing a result identity with identical arguments returns its saved receipt; different arguments conflict. New production completes by accepting saved file bytes with a receipt; style extraction and reviews save Wiki files without activating preferences. Legacy structured candidates still require their matched durable successful turn. Host image workers consume the accepted plan; image tools receive image prompts and no text-model credentials. The Workbench assistant manages feedback through `media_desk_edit` with `add_metric`, `update_metric` and `delete_metric`. Global rule reviews list works with `media_desk_read` using `kind: "work"` and an omitted, null or empty `id`, then select returned work IDs to read current Notes and fixed AI-original references. A global stage has `workId: null`; its stage and association IDs do not identify works. Metrics return their associated work as `itemId`, or null when unassociated; unassociated metrics cannot support claims about a specific work. Reviews may return no proposals when evidence is insufficient. Proposed rules require user review.

#### Token effect

Large reads return slices of the complete object's JSON text with `nextOffset`; successive slices reconstruct the object. The limit counts slice characters, with bounded pagination fields added to the response. Research and writing use one continuing task in the retained work Session; selected images are scheduled after file acceptance. Style extraction uses explicitly selected samples, while rules remain reviewable proposals. Image requests use the independently configured backend.

#### KV Cache effect

The plugin does not manage a KV cache. Repeated prompt prefixes may be reused by a provider, while changing content, dates, rules or model selection may reduce prefix reuse; no cache hit is guaranteed.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Compatibility is pinned to the complete DSH `0.3.0-rc.2` Web profile. Scheduling does not publish to platforms, image failures can coexist with a completed production, and interrupted manuscripts can continue in their retained work conversation. Profiles using the same DSH home share workbench data and associations.
- Plugin generation uses native Sessions; the Agent edits content directly and the npm CLI only reads and validates. Syntax/build checks and controlled-model fixtures do not establish real model quality, paid image-service availability or subscription sign-in. The local acceptance record states the observed real model and browser results.
- Unsent attachments stay in the DSH browser runtime and do not survive a hard refresh; send them first or add them again. DSH manages sent attachment history and saved text drafts.
- Interrupted or failed native creation stays pending. **Retry session binding** validates and binds the recorded Session without sending input or replacing its history. Without a recorded Session ID, use **Start a new conversation**. Inspect `/media-desk/sessions` or `<DSH_HOME>/media-desk/sessions.json` for retained errors and identities.
- Migration preserves legacy work text, drafts, fixed AI originals, saved languages, collected material and editable writing preferences. Accepted media uses `notes/assets/<work-title>/`; sensitive provider settings and raw metrics remain outside Notes. Global undo is retired; retained legacy undo saves can still be recovered. Task-owned candidates need their task validation before a save retry can accept them.
- Cooperative locks cover same-machine local Hosts. Ordinary editors do not take them. Retained editor handles can change displaced files after acceptance; subsequent reads preserve both versions and report a conflict. Notes publication and Store acceptance are separate steps, with a recovery journal rather than a filesystem transaction. DSH can force process exit after its five-second shutdown timeout, leaving production interrupted even when the launcher exits with code zero.

### Dev Note

None.
