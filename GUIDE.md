# Media Desk user guide

English | [中文](GUIDE.zh.md)

## Summary

Capture ideas, research your Wiki through native DSH conversations, edit the current Notes Markdown, and produce scripts and visual assets. The five workbench views retain works, styles, people, schedules and manual performance review. Publishing and video assembly remain manual.

## Table of Contents

- [Start and migrate](#start-and-migrate)
- [Create and continue](#create-and-continue)
- [Create with the Media Desk skill](#independent-skill)
- [Use the five views](#use-the-five-views)
- [Images and export](#images-and-export)
- [Notes recovery](#notes-recovery)
- [Costs and limits](#costs-and-limits)
- [Further Exploration](#further-exploration)

<a id="start-and-migrate"></a>
## Start and migrate

Install this fork using [the package instructions](README.md#use-this-package) in the complete DSH `0.3.0-rc.2` Web profile. Open Media Desk in the sidebar. Set `WIKI_PATH` to an existing Wiki on the Agent machine, or use the default `~/wiki`; the Host `wikiPath` setting can override it. Missing Wiki or native components produce an error that identifies the repair needed.

Before using legacy data, stop old Media Desk processes. Open **Recover saves and migrate** and choose **Move legacy work to Notes**. A verified private backup precedes file publication. Work identities, source ideas, drafts, fixed AI originals, selected samples, sources, custom preferences, languages, accepted images, metrics, schedules and settings remain available. Repeating migration reuses its receipt; unknown original languages use `und`.

## Create and continue
<a id="create-and-continue"></a>

Open a work in Studio and send a request in its embedded native conversation. Each work retains one ordinary DSH Session labeled **Work assistant · title**; **Workbench assistant** has a separate Session for global discovery, styles and reviews. Files and knowledge are shared; conversations remain separate. The workspace entry and workbench open the same history, including tools, approval, questions, attachments and native draft input. Reopening the panel preserves the association.

Registering a link immediately starts llm-wiki ingestion. Source-only ingestion is valid; failed ingestion retains the link and notes and offers retry. Each work selects its own style; extracting a style only saves it.

New conversations follow the DSH default model; existing conversations retain their selected model. Choose the text model in the native conversation. A model change reaches the next step that has not prepared its request. Before production, choose **Script** or **Article**; scripts use one sentence per line, and articles use natural paragraphs. The selection becomes the workbench default for works without an existing production. Clear **Generate images** to produce text and retain image descriptions for later individual redraws. Settings controls automatic images for new works; existing productions retain the previous format and image choice. **Produce** freezes these choices and admits one Host-owned plan attempt; repeated clicks reuse the active attempt. The Agent uses llm-wiki and the selected material, active style, enabled rules and personal voice. A successful accepted plan starts the body and selected image workers. Submitted or streaming candidates become formal text only after the matching successful native turn and Notes save.

Native **Stop** stops the current turn and retains pending input; already admitted images can settle. **Cancel production** stops the whole attempt and its images. Queue edits, removal and steering invalidate changed stage input. You can send again after Stop. **Start a new conversation** first stops active owned work, then binds a fresh Session; the old history, old pending inputs and accepted content remain.

If session creation is incomplete, restore the required Wiki and DSH profile components, then choose **Retry session binding**. It reuses the recorded Session, preserves its model and history, and sends no message. If no Session ID was recorded, choose **Start a new conversation**; the previous association remains available for inspection. An unavailable model does not prevent binding; select an available model in the native conversation before producing again.

Select a passage in the body and choose **Ask the assistant to edit this**. It enters the native draft with its selected content version. The Agent rereads the registered Notes file, edits it with native file tools and runs `media_desk_validate`; repair any reported format errors in the file. The workbench picks up valid changes on refresh. Direct edits survive Stop or a failed turn and do not create a workbench undo entry. If the passage has changed, select it again from the latest body. Workbench saves and structured stages retain their version and conflict checks.

<a id="independent-skill"></a>
## Create with the Media Desk skill

Use the [Media Desk skill](skills/media-desk/SKILL.md) for the relevant editorial task. Read the work and enabled preferences first, edit content with the Agent's file tools, then use `media-desk validate` and repair reported errors. The npm CLI ships with the plugin and reads the same registered files; it does not save or automatically repair them.

Rule learning compares the current body with fixed AI originals and optional feedback from the conversation. A separate edit-summary document is not required. Proposals retain evidence, scope and examples for review before enablement.

The Agent writes proposals directly to `notes/preferences/rules/<rule-id>.md`; opening the plugin or clicking **Writing rules → Refresh** registers valid proposals while validation stays read-only. The rule list reports duplicate and invalid files. Deleted rules do not reappear from retained files; use a new ID to propose them again. Other new content still needs registration; the plugin enables rules and accepts media. The [file and CLI reference](skills/media-desk/references/runtime.md) defines formats and commands.

<a id="use-the-five-views"></a>
## Use the five views

- **Idea wall:** capture notes, ordinary public links and uploads; filter and open a work.
- **Content board:** move works through idea, outline, draft, ready and published.
- **Styles:** choose a writing style and retain custom style cards.
- **Schedule:** place a work on the calendar; publish manually and update its status.
- **Insights** lets you log feedback, review edits, see which Wiki topics your work covers and open archived reviews.

Select a built-in style or extract a custom style from explicitly pasted or selected webpage author samples. Knowledge summaries supply evidence rather than author style. Review generated rule proposals and enable the ones you want. Exporting `media-desk-voice` uses the currently active custom style and rules; an old exported skill cannot silently reactivate a disabled rule.

Choose **Review** in the Insights queue or **Learn rules from these edits** in a work’s **Body** tile. You can add an edit summary or leave it blank. The assistant checks existing rules and compares the saved text with the fixed AI original, ignoring file metadata and generated illustrations and links. Ordinary edits do not trigger learning. Keep pending suggestions in `notes/reviews/<work-id>.md`. Article lengths, parameters and numbers apply to the individual work.

Review evidence, scope, examples and related rules under **Styles → Writing rules**. Enable the rules you want before starting production. Each attempt uses fixed preference versions and requires a check for each enabled rule. Expand the assistant’s checks below the body and recheck after edits.

Use **Log feedback** in Insights or the work editor to save reader comments alone or add counts. Selecting an unpublished work checks the option to mark it published on the chosen platform. Clear the checkbox to keep its status. You still publish on the platform yourself. Use **Paste for assistant** for raw analytics, comments or a summary. The assistant checks matches and leaves publication status unchanged. Edit or delete recent entries in **Feedback log**.

For each work and platform, only the latest numeric cumulative snapshot counts. Daily increments add up separately, so avoid overlapping periods. A comment alone preserves the previous snapshot. Unlinked entries add to platform observations only. When a work has imported totals, those take precedence over manual counts. Historical accounts, posts, links and metrics remain available. There is no automatic account collection, Monid setup or live post tracking.

Use **Run periodic review** to compare recent works, even without metrics. **Wiki topic coverage** uses the works’ linked sources. Select a topic or browse unused contested pages to start a new work. The **Wiki review archive** lists up to 200 reports in `notes/reviews/`. Open a report and choose **Suggest Wiki updates** to inspect target pages and evidence before confirming changes, or **Create ideas from review** to ask the assistant to check for duplicates and create ideas with verified sources.

<a id="images-and-export"></a>
## Images and export

For standalone image requests, use the global [image-generation skill](skills/image-generation/SKILL.md). Media Desk passes visual briefs to it and accepts returned files through the asset operation; plugin workers use its execution scripts. Independent HTTP configuration and result receipts are described in the [image reference](skills/image-generation/references/http.md). File validation does not replace visual inspection.

Configure an image source in Settings. The Agent plans the needed illustrations and storyboards for each work. The HTTP source supports OpenAI-compatible Images APIs, synchronous Bailian generation and asynchronous Wan tasks. Select the matching protocol or provider preset and use your private key. The tool source reuses compatible `image_generate` registration from `dsh-plugin-subscriptions`, including its collision alias. Tool size and quality are independent of retained HTTP settings. **Generate test image** makes a real paid or quota-consuming request; detection alone does not verify login or quota.

Host tool policy and current subscription-tool preferences apply to background images. A call needing unsupported approval fails; it does not inherit the visible Session’s restrictions or account affinity. Tool failures have no automatic HTTP fallback or additional tool retry. A pure Code Mode/PTC executor cannot directly call this root image tool. HTTP rate-limit retries remain bounded within one image attempt.

Without an image service, accepted script and storyboard descriptions remain useful. A failed image preserves the accepted script and other assets; redraw that image independently. Accepted bytes live once under `notes/assets/<work-title>/`. Files use names such as `cover.jpg`, `image-01.jpg` and `shot-01.jpg`; redraws receive a short suffix. A retained save failure can be retried after repairing storage, without generating again.

**Save** creates a fresh export folder every time, containing the accepted script, storyboard, available images, optional composed video cover, `sources.md` and `manifest.json`. Sources remain separate from spoken text. The manifest identifies the content snapshot, image fingerprints and missing assets. A new plan without its accepted script cannot mix with an old script in an export. Exports with the same title never reuse old folders or files.

<a id="notes-recovery"></a>
## Notes recovery

The **Body** tile edits `notes/works/<title>.md` directly. Titles can change without renaming that file. **Work language** switches retained language versions. Materials use `notes/materials/`; custom voice, styles and rules use `notes/preferences/`; fixed AI originals and earlier formats use `notes/.media-desk/history/<work-id>/`. `notes/index.md` provides managed navigation while retaining unrelated prose.

History retains the current manuscript, this production’s fixed AI original and the manuscript preceding regeneration. Saved languages, inactive formats, cited evidence and unresolved recovery remain available. Global undo is retired. Identical frozen snapshots reuse a file. External byte changes are checked on reads and before acceptance. **Relink work file** accepts a regular owned work file with the same identity and language. For a save failure, repair the reported location or permission, then retry the retained native or media candidate in the recovery dialog. Retry returns an existing receipt when acceptance already succeeded. A stopped or superseded candidate cannot be accepted.

For a version conflict, review the current body and retained external version, then keep the current body or adopt the repaired external version. Both versions and the candidate remain available. Refresh if the file changes again. The manuscript-version panel previews the fixed original or previous manuscript and restores only the body. Removing registration preserves Wiki files; plugin metrics have no undo guarantee.

To organize existing ID filenames and visible history, stop DSH and run the following from this package with the stopped home and Wiki paths. The command creates and verifies a private backup, organizes files and references, consolidates save records and removes expired undo files. Keep this package version when restarting; older packages cannot read renamed media or single save journals safely.

```sh
node scripts/organize-notes.mjs "$DSH_HOME" "$WIKI_PATH"
```

For offline rollback, stop the selected DSH writer. In the built checkout, set `DSH_HOME`, `WIKI_PATH` and `MEDIA_DESK_MIGRATION_ID` to the stopped profile’s home, Wiki and verified backup ID, then run:

```sh
node src/notes-rollback.js "$MEDIA_DESK_MIGRATION_ID"
```

Rollback verifies and restores pre-migration data while preserving post-migration files, displaced editor evidence and native Session logs. Restart with the old package and restored data. The old package cannot read the new Notes reference format safely.

<a id="costs-and-limits"></a>
## Costs and limits

The plugin supplies no model credentials. Text uses the native Session model account; images use the selected image service or subscription quota. Credentials stay in the private DSH/settings storage. Provider availability, factual accuracy and writing quality need separate checks. Same-machine cooperative directory locks cover Media Desk Hosts, while ordinary editors require byte checks and retained-version recovery. Cross-machine shared-folder writes and exactly-once external billing are unsupported.

<a id="further-exploration"></a>
## Further Exploration

- [Package contract and development](README.md)
- [Original project](https://github.com/woniuniuniu/dsh-media-desk)
- [MIT license and original attribution](LICENSE)

### Dev Note

None.
