# Working on Summar

Keep working rules for Codex and Claude Code in this file. They apply throughout the repository.

## Where to make changes

- The Obsidian plugin starts in `src/main.ts`. Follow its imports to the handler that owns the feature. The registered Summar view is in `src/view/SummarView.ts`.
- For settings changes, check the types in `src/types.ts`, defaults in `src/main.ts`, settings handling in `src/pluginsettingsv2.ts`, and controls in `src/summarsettingtab.ts`. Preserve settings saved by earlier plugin versions.
- Edit plugin assets in `src/`. The build copies the manifest, styles, model and pricing catalogs, prompts, and calendar helpers into `dist/`. The macOS installer has its own project under `Summar Installer/`.

## Making a change

- Identify the target and acceptance criterion before exploring. Ask when different interpretations would change the work. Check `git status --short` and preserve existing edits.
- Follow the neighboring module's conventions. Put new feature logic in a focused module, pass in its dependencies, and reuse the existing implementation of shared behavior. Check sibling callers before changing a handler or shared utility.
- Keep code and comments in English. Make new UI text localizable and use theme-aware colors that work in both Obsidian themes.
- For a bug fix, reproduce the failure in a regression test, verify it fails before the fix, then run it against the fix. Keep unrelated refactoring separate.

## Planning and reviewing high-impact changes

Before changing persisted settings or behavior across multiple stages (for example, recording, transcription, and summarization), write a short plan. Identify the affected entry points and stages, how existing vault data and settings will behave, and which checks will demonstrate the intended outcome.

After implementation, compare the actual diff and test results with the plan. Match the depth of review to the impact. For a settings migration, check an example saved by an earlier version. For a multi-stage workflow, check what the next stage receives on success and after a failure. Record any material deviation and how it was verified.

## Verifying the plugin

Run commands from the repository root with dependencies installed.

| Command | What it checks |
| --- | --- |
| `npm run prebuild` | TypeScript checks for plugin and test sources. |
| `npm test -- --runInBand` | Unit and integration suites using Jest, jsdom, and the Obsidian mock. Use `npm run test:unit` or `npm run test:integration` for a focused run. |
| `npm run build` | Type-checks, bundles the plugin and packages the runtime assets into `dist/summar.zip`. |
| `npm run test:e2e` | Checks files deployed to the local Obsidian TestVault. Review the vault path in `scripts/test-e2e.sh` first. The script can invoke local deployment if the plugin directory is missing. |

Report the commands run and their actual results. There is currently no npm lint script. The scheduled/manual workflow in `.github/workflows/ci.yml` tolerates lint and Jest failures, so inspect the local test results before reporting success.

## Git and releases

Keep commits focused and obtain fresh approval for each commit unless the requested workflow explicitly includes committing. Preserve existing work when undoing edits by reversing only the exact change. A push to `main` that changes `src/manifest.json` triggers the release workflow, which builds the installer, publishes artifacts and updates tags.
