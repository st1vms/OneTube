# Contributing to Picalu

Thank you for reviewing and contributing to **Picalu**! This repository is **source-available** (not open source) under the **PolyForm Noncommercial License 1.0.0** (`LICENSE.md`), allowing community review, noncommercial personal/educational/research use, and code contributions.

## How to Inspect, Build, and Test

Requires **Git** and **Node.js 22+**.

1. Install dependencies:
   ```bash
   npm install
   ```
2. Run typechecking, vulnerability audit, and unit tests before opening a pull request:
   ```bash
   npm audit --audit-level=low
   npm run typecheck
   npm test
   ```
3. Build the extension packages:
   ```bash
   npm run build:cws
   npm run build:bundled
   ```
4. If reporting a bug, export a **privacy-safe redacted diagnostic bundle** from **Dashboard -> Activity & Diagnostics** (leave *"Include sensitive data"* unchecked) so no personal watch history or rule keywords are shared.

## AI-Generated & AI-Assisted Contributions

AI-generated and AI-assisted contributions are **welcome**, provided that:

1. You strictly follow every workspace rule, compliance checklist, privacy/redaction requirement, and verification gate documented in [`AGENTS.md`](AGENTS.md) (including keeping the Dashboard **Guide & Tips** panel synchronized, enforcing privacy-safe diagnostics, maintaining legal/licensing notices, regenerating `THIRD_PARTY_LICENSES.txt` if runtime dependencies change, and passing `npm audit --audit-level=low`, `npm run typecheck`, and `npm test`).
2. You have personally reviewed, tested, and understood the submitted changes and accept full responsibility for them under the Contributor License Agreement below.
3. You confirm that you have the right to submit the material under the Contributor License Agreement and that it does not knowingly reproduce restricted third-party code or introduce incompatible licenses.

## Contributor License Agreement (CLA)

Because Picalu is source-available under the PolyForm Noncommercial License 1.0.0 while official Chrome Web Store releases are distributed commercially by the copyright holder, **all accepted contributions require the following grant of rights**:

By submitting any Contribution (including any pull request, patch, source code, documentation, UI asset, or sample code submitted through GitHub or any other channel) to this project, **You** agree to the following terms:

1. **Ownership Retained:** You retain ownership of the copyright in your Contribution.
2. **License Grant to Maintainer:** You hereby grant **Stefano Raneri** ("Maintainer") and his successors and assigns a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright and patent license to reproduce, prepare derivative works of, publicly display, publicly perform, distribute, and sublicense your Contribution (in both source and binary/packaged forms) under:
   - the **PolyForm Noncommercial License 1.0.0** (or any future license selected for the public repository), and
   - **separate commercial terms or end-user agreements** (including Chrome Web Store commercial distributions under `TERMS_OF_USE.md`).
3. **Authority & Originality:** You represent that you are legally entitled to grant the above license, that each Contribution is your original creation (or you have sufficient rights to submit it under this CLA), and that no Contribution introduces undisclosed third-party proprietary or copyleft dependencies incompatible with the project's distribution.
4. **No Obligation to Merge:** Maintainer is under no obligation to accept or use any Contribution.
5. **Disclaimer of Warranties:** Except for the express representations in Section 3 above, You provide each Contribution on an **"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND**, either express or implied, including, without limitation, any warranties or conditions of title, non-infringement, merchantability, or fitness for a particular purpose.
6. **Moral Rights:** To the fullest extent permitted by applicable law, You waive and agree not to assert any moral rights (including rights of attribution, integrity, or objection to modification) in your Contribution against Maintainer or anyone using, modifying, or distributing Picalu under the licenses granted above. Where moral rights cannot be waived under applicable law, You irrevocably consent to Maintainer and downstream users exercising all rights granted under this CLA—including modifying, adapting, refactoring, translating, or removing any part of your Contribution—without separate approval or attribution beyond normal version-control history.
7. **AI-Generated Contributions:** If any part of your Contribution was generated or assisted by AI tools, You confirm that You reviewed and verified it, complied with all requirements in [`AGENTS.md`](AGENTS.md), and remain fully responsible for your representations under Section 3 and the grants in this CLA.

If you are submitting a Contribution on behalf of an employer, you confirm that your employer has authorized you to make the Contribution under these terms.
