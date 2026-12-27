<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<h1 align="center">
  <a href="https://study.hatsuyuki.app/"><img src="./docs/assets/quiz-ledger.svg" width="100%" alt="Quiz Ledger"></a>
</h1>

<p align="center">
  <strong>Find your university course and term. Practise, take notes and revisit mistakes in your browser.</strong>
</p>

<h3 align="center"><a href="https://study.hatsuyuki.app/">Visit Quiz Ledger · study.hatsuyuki.app ↗</a></h3>

<p align="center">
  <a href="https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml"><img src="https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml/badge.svg?branch=hatsuyuki-backend&amp;event=push" alt="Quiz CI and release"></a>
  <a href="#run-locally"><img src="https://img.shields.io/badge/Node.js-24-21615a?logo=nodedotjs&amp;logoColor=white" alt="Node.js 24"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-9f522f" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://study.hatsuyuki.app/#home"><strong>Start practising ↗</strong></a>  ·
  <a href="https://account.hatsuyuki.app/#account">Sign in &amp; sync</a>  ·
  <a href="#course-catalogue">Courses</a>  ·
  <a href="#share-a-bank">Contribute</a>  ·
  <a href="#run-locally">Run locally</a>
</p>

## Try a question

**STATX 303 · Stochastic Processes** &nbsp; Single choice, adapted from [MC01](https://github.com/Hatsuyuki017/Quiz/blob/7583feb6997f2f48abe6521f054919ecd9560e93/banks/2026-s2/statx303.json#L1743).

Look at the Markov chain in the banner. From state 1, you have an equal chance of staying in 1 or moving to 2. From state 2, you have a 20% chance of moving back to 1 on the next step.

**If you start in state 1, what is the probability of being in state 1 after exactly two steps?**

**A**　0.35　　 **B**　0.25　　 **C**　0.50　　 **D**　0.65

<details>
<summary>Show the answer and reasoning</summary>

**A · 0.35**. Two paths end in state 1 after two steps.

| Path | Probability |
| :--- | ---: |
| 1 → 1 → 1 | 0.5 × 0.5 = 0.25 |
| 1 → 2 → 1 | 0.5 × 0.2 = 0.10 |

The paths are mutually exclusive, so their probabilities add up to **0.35**. If you chose B, you counted the chance of staying put twice but missed the trip to state 2 and back.

</details>

## Start practising

If the site opens in Chinese, go to **备份与设置 → 界面语言 → English**. Changing the interface language leaves questions and explanations in their original languages.

1. Open the [public banks](https://study.hatsuyuki.app/#home) and select **Adelaide University**. When **Term offered** appears, choose **26S2**. Select **Stochastic Processes** under **Course name**, then make sure its course card is selected.
2. Under **This round**, choose **Unseen**, set the length to **10** and select **Start**. Filter by unit, question type or difficulty where available.
3. Answers are saved as editable drafts while you move between questions. Submit one answer to see feedback immediately or submit the round together. Unanswered questions are skipped. Complete any self-assessments to see your results.
4. Check the explanation after submitting an answer and use Markdown and LaTeX to record your reasoning. Next time, resume the round or practise just the questions in **Mistakes**. A question stays there while your error rate for it exceeds 30%.

**Guest progress stays in your browser.** Export a backup from **Settings** before changing devices or clearing browser data. To sync answers, notes and your current round across devices, [sign in](https://account.hatsuyuki.app/#account) before you start. The public and account sites keep separate local practice records.

[Omni](https://account.hatsuyuki.app/omni/) adds a study calendar, a journal and meeting notes. Quiz Ledger and Omni share an account, session and database. Sign in once to use both on the same host. If the account domain is unavailable, use the [Render fallback](https://hatsuyuki-backend.onrender.com/). Switching hosts requires signing in again.

## Course catalogue

The [bundled catalogue](./banks/catalog.json) contains **919 questions across 5 courses at 2 universities**. Each course links to its source JSON.

| University | Term | Course | Questions |
| :--- | :--- | :--- | ---: |
| Adelaide University | 26S2 | [STATX 303 · Stochastic Processes](./banks/2026-s2/statx303.json) | 232 |
| Adelaide University | 26S2 | [AO · Advanced Optimisation](./banks/2026-s2/advanced-optimisation.json) | 150 |
| Adelaide University | 26S2 | [STAT 3006 · Computational Statistics](./banks/2026-s2/stat3006.json) | 150 |
| Ocean University of China | Spring 2026 | [毛概 · Mao Zedong Thought and Socialism with Chinese Characteristics](./banks/sizheng/mao.json) | 245 |
| Ocean University of China | Spring 2026 | [习概 · Xi Jinping Thought on Socialism with Chinese Characteristics for a New Era](./banks/sizheng/xi.json) | 142 |

The three Adelaide banks come from [Quizzz](https://github.com/Hatsuyuki017/Quizzz). The Ocean University of China banks are in Chinese.

## Share a bank

Open **Question templates** on the contribution page to edit prompts, options, required fields and scoring rules. Save a reusable template or choose **Add to bank** for each question and download the resulting JSON. Try the [11-type example bank](./templates/all-types.zh.json).

The [bank template](./templates/bank.template.json) includes examples of true/false, single-choice, multiple-choice and fill-in-the-blank questions. You can also import a Quizzz bank. To [validate a file in your browser](https://study.hatsuyuki.app/#contribute), choose the main `.json` file. The companion `.figures.json` file contains illustrations only.

- **Practise privately.** Sign in, open **My account**, check the school, course name and term, then choose **Save privately**. For general exams, select **General bank** to omit the school and term. The exam year is optional. Only you can view the original unless you grant the site owner temporary access. During review the owner can preview the fields that would be public.
- **Share publicly.** Submit the saved bank separately, with your name or anonymously. A public copy appears only after the site owner approves it.
- **Add a bundled course.** Follow the [contribution guide](./docs/CONTRIBUTING.md) to register the course, validate the bank and rebuild the offline bundle. Open a pull request against `hatsuyuki-backend`.

Only share material you have permission to publish. To suggest a correction, sign in, select **Report issue** on the question and explain your reasoning.

## Run locally

Use **Node.js 24**. The server has no runtime npm dependencies.

```sh
git clone --branch hatsuyuki-backend https://github.com/Hatsuyuki017/Quiz.git
cd Quiz
node server/local.mjs
```

Open [Quiz](http://127.0.0.1:8787/) or [Omni](http://127.0.0.1:8787/omni/). On macOS, you can also double-click [start-local.command](./start-local.command) after cloning. Press `Ctrl+C` to stop the server.

The local test database lives at `~/.quiz-ledger-local/db/ledger.sqlite` and is isolated from production. Use fictional data. To test owner features, open the [local activation page](http://127.0.0.1:8787/#activate) and enter the code printed in the terminal. The terminal also previews verification emails locally.

<details>
<summary><strong>Validate banks and run the test suite</strong></summary>

Run the following from the repository root with Python 3.12 and Node.js 24. Validation alone requires no TeX installation.

```sh
python3 tools/build.py --check
```

The full suite uses npm to install its test dependency. These commands install the DOM test dependency in a temporary directory and check the banks, database isolation, accounts, UI and offline preview.

```sh
tmp_dir=$(mktemp -d)
npm install --prefix "$tmp_dir" --ignore-scripts --no-audit --no-fund linkedom@0.18.15
QL_TEST_DOM="$tmp_dir/node_modules/linkedom/worker.js" python3 tools/ci.py
```

</details>

<details>
<summary><strong>Development branch, Omni integration and releases</strong></summary>

The default branch, `hatsuyuki-backend`, maintains the legacy backend. The `main` branch retains historical versions and `gh-pages` holds the current static site. Run `git pull --ff-only` before working on the legacy backend to pick up automated integration commits.

Pull requests run the tests. The [legacy backend workflow](https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml) handles backend tests, sync and Render deployments. The [workflow on gh-pages](https://github.com/Hatsuyuki017/Quiz/blob/gh-pages/.github/workflows/quiz-static.yml) publishes the homepage and practice site separately.

The workflow checks [Omni’s main branch](https://github.com/Hatsuyuki017/Omni) every 15 minutes. When it finds an update, it rebuilds the web modules and runs integration tests before updating the shared backend.

Keep databases, secrets, private banks, personal data, emails and operational logs out of Git.

</details>

## Developer documentation

[Bank schema](./schema/bank.schema.json) · [API](./docs/API.md) · [University directory](./docs/DIRECTORY.md) · [Omni integration](./docs/OMNI.md) · [Deployment, backups and recovery](./docs/DEPLOYMENT.md)

Released under the [MIT License](./LICENSE).
