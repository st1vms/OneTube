# Contributing to OneTube

Thank you for reviewing and contributing to **OneTube**! This repository is source-available under the **PolyForm Noncommercial License 1.0.0** (`LICENSE.md`), allowing community review, noncommercial personal/educational/research use, and code contributions.

## How to Inspect, Build, and Test

1. Install dependencies:
   ```bash
   npm install
   ```
2. Run typechecking and unit tests before opening a pull request:
   ```bash
   npm run typecheck
   npm test
   ```
3. Build the extension packages:
   ```bash
   npm run build:cws
   npm run build:bundled
   ```
4. If reporting a bug, export a **privacy-safe redacted diagnostic bundle** from **Dashboard -> Activity & Diagnostics** (leave *"Include sensitive data"* unchecked) so no personal watch history or rule keywords are shared.

## Contributor License Agreement (CLA)

Because OneTube is source-available under the PolyForm Noncommercial License 1.0.0 while official Chrome Web Store releases are distributed commercially by the copyright holder, **all accepted contributions require the following grant of rights**:

By submitting any Contribution (including any pull request, patch, source code, documentation, UI asset, or sample code submitted through GitHub or any other channel) to this project, **You** agree to the following terms:

1. **Ownership Retained:** You retain ownership of the copyright in your Contribution.
2. **License Grant to Maintainer:** You hereby grant **Stefano Raneri** ("Maintainer") and his successors and assigns a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright and patent license to reproduce, prepare derivative works of, publicly display, publicly perform, distribute, and sublicense your Contribution (in both source and binary/packaged forms) under:
   - the **PolyForm Noncommercial License 1.0.0** (or any future license selected for the public repository), and
   - **separate commercial terms or end-user agreements** (including Chrome Web Store commercial distributions under `TERMS_OF_USE.md`).
3. **Authority & Originality:** You represent that you are legally entitled to grant the above license, that each Contribution is your original creation (or you have sufficient rights to submit it under this CLA), and that no Contribution introduces undisclosed third-party proprietary or copyleft dependencies incompatible with the project's distribution.
4. **No Obligation to Merge:** Maintainer is under no obligation to accept or use any Contribution.

If you are submitting a Contribution on behalf of an employer, you confirm that your employer has authorized you to make the Contribution under these terms.
