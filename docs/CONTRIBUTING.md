# 接入题库

如果只想自己使用或想投稿，在个人主页选择 JSON 文件即可。上传时核对开课学校、课程名称、开设学期，详见[上传 API 说明](API.md)。网页上传后先进入私有题库，站长审核通过才会公开。上传文件不用登记目录、编译图形或提交 PR。

现有模板沿用 [Quizzz 的四题型模板](https://github.com/Hatsuyuki017/Quizzz/blob/43f84e438bfd36b0c473e1c98569b4aa89a6f1a2/templates/bank.template.json)。导入阿德莱德大学 26S2 的三门课时，选择 `statx303.json`、`advanced-optimisation.json` 或 `stat3006.json` 主文件。系统会按内置目录补全缺少的学期，保存前可以修改。请勿把 `.figures.json` 当成题库上传。

私有练习和审核后的公开副本可以复用内置配图。开课信息、题号、图形标识和 LaTeX 源码必须对应。网页不会执行上传的 TeX，也不直接载入用户提供的 SVG。新增或改动的图形需要按下文编译并随内置题库发布，在此之前页面会显示图形源码。

下文是将公开题库加入默认离线包的 GitHub 贡献流程。切勿提交私有题库、凭据或真实学生资料。

## 同步 Quizzz 的 26S2 课程

只同步 [Quizzz](https://github.com/Hatsuyuki017/Quizzz) 的 STATX 303、AO 和 STAT 3006。先在项目根目录预览改动。第一行会显示本次读取的提交 SHA，后续文件均来自同一提交。

```bash
python3 tools/sync_quizzz.py
```

确认课程、题量和变动题号后，将下方的 `SHA` 换成第一步输出的 40 位提交号。已有本地副本时也可使用 `--source /path/to/Quizzz` 代替 `--commit SHA`。省略 `--apply` 时只预览。同步前请先保存本地对三门课的改动，源数据会替换对应文件。

```bash
python3 tools/sync_quizzz.py --commit SHA --apply
python3 tools/build.py --check
python3 -m unittest discover -s tests -p test_sync_quizzz.py
node --test tests/*.test.mjs
```

同步程序保留本地学校和学期标签，检查题号、题型、答案结构、图形引用及源码摘要。旧题号消失、题型变化、学校或开课学期不符、缺图时整个更新都会停止。检查通过后更新题库、配图与 `banks/bundle.js`。请核对改动过的题干和答案，避免把新题套用到旧题号上。此命令不修改账号、练习数据库或线上分支。

发布时将审核过的改动提交至 `hatsuyuki-backend`，由 [自动发布流程](https://github.com/Hatsuyuki017/Quiz/actions/workflows/pages.yml) 验证后更新 Render 和 GitHub Pages。用新标签页筛选「阿德莱德大学」和「26S2」，检查三门课的题量和配图。若要更新单文件预览，运行 `node tools/preview.mjs`。

## 1. 题库文件

复制 `templates/bank.template.json`，放到 `banks/<学期>/<课程>.json`，例如 `banks/2027-s1/math2100.json`。模版里四种题型各有一道示例题，其中一道带图。`_readme` 字段只是给人看的说明，写完后删掉。

### 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `schema` | 是 | 固定写 `"quiz-ledger/bank@1"`。 |
| `id` | 是 | 题库的唯一标识，只用小写字母、数字和连字符，建议带上学期，例如 `math2100-2027s1`。作答数据以它为键，发布之后不要改。 |
| `course` | 是 | 填写 `code`、`institution`（开课学校全称）、`title`（课程全名）、`term`（开设学期）。`language` 可选。 |
| `meta` | 否 | `version`、`updated`、`authors`、`source`、`note`，用于记录题库的版本和出处。 |
| `figure_preamble` | 否 | 编译图形用的 LaTeX 导言区，写到 `\begin{document}` 之前为止。省略时默认载入 TikZ、pgfplots、amsmath、amssymb 和 arrows.meta。 |
| `units` | 是 | 章节列表，每项有 `id` 和 `title`，`group` 可选（用来标注模块）。数组的顺序就是按章节顺序作答时的顺序。 |
| `questions` | 是 | 题目数组。 |

例如中国海洋大学的毛概课程填写 `"institution":"中国海洋大学"`、`"title":"毛泽东思想和中国特色社会主义理论体系概论"` 和 `"term":"2026-spring"`。学期由四位年份和学期代码组成，春夏秋冬用 `spring`、`summer`、`autumn`、`winter`，按序号开课可用 `s1`、`s2`、`s3`。学校、课程名称或学期不同，应使用独立的题库 ID。

### 题目字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 题库内唯一，只用字母、数字、点、下划线和连字符。统计数据以它为键，题目发布后不要改号。 |
| `type` | 是 | `true_false`、`single_choice`、`multiple_choice`、`fill_blank` 之一。 |
| `unit` | 是 | 所属章节，必须是 `units` 里出现过的 `id`。 |
| `section` | 否 | 更细的小节名。 |
| `topic` | 否 | 知识点。 |
| `difficulty` | 否 | 1、2 或 3。 |
| `tags` | 否 | 字符串数组，例如 `["practice exam"]`。题目上会显示标签，开始练习前可以按标签筛选；不带标签的题归入「无标签」。 |
| `question` | 是 | 题干。 |
| `options` | 选择题必填 | `[{ "label": "A", "text": "…" }, …]`，至少两项，标签不能重复。 |
| `answer` | 是 | 见下表。 |
| `accept` | 否 | 仅填空题。每个空另外可接受的写法，例如 `[["1.0"], ["2.718"]]`。 |
| `explanation` | 否 | 解析，提交后显示。 |
| `figure` | 否 | `null`，或 `{ "latex": "…", "caption": "…", "id": "…" }`。 |

### 各题型的 `answer`

| 题型 | 写法 | 例子 |
|---|---|---|
| `true_false` | 布尔值 | `true` |
| `single_choice` | 一个选项标签 | `"B"` |
| `multiple_choice` | 标签数组，须与作答完全一致才算对 | `["A", "C"]` |
| `fill_blank` | 字符串数组，每个空一个 | `["$\\tfrac13$", "$e^{-2}$"]` |

## 2. 文本约定

题干、选项、填空答案、解析和图注都是带 LaTeX 的纯文本。

- `$…$` 是行内公式，`$$…$$` 是独立公式，由 KaTeX 渲染。KaTeX 支持的命令见 <https://katex.org/docs/supported>。
- 公式之外可以使用 `\emph{}`、`\textit{}`、`\textbf{}`、`\texttt{}`、`\underline{}`，以及 `\%`、`\&`、`\#`、`\_`、`\$`。`--` 显示为短横线，`---` 显示为长横线，`~` 是不换行空格。
- 空一行另起一段，`\\` 强制换行。
- 其余内容原样显示。HTML 标签不会被解析。
- JSON 里的反斜杠要写两个：`\frac` 写成 `\\frac`。

### 填空题

在题干里用四个或更多下划线 `____` 标出每个空，空的数量必须等于 `answer` 的长度。空可以写在公式外，也可以写在公式里（`$\min(1,\ \text{____})$`）。

提交后平台先自动比对：去掉空格和 `$`，把 `\tfrac12`、`\dfrac{1}{2}`、`\frac{1}{2}` 都看作 `1/2`，数值相差在千分之一以内视为相同（`0.5` 与 `1/2`）。能比对上就直接判对。比对不上时显示参考答案，由作答者自己判定对错。所以答案是一句话或一个较复杂的式子也没有问题，写出最规范的那个形式即可；常见的等价写法可以放进 `accept`。

## 3. 图形

`figure.latex` 写一段可以独立编译的图形代码，通常是一个 `tikzpicture` 环境。`tools/build.py` 会把 `figure_preamble`、`\begin{document}`、这段代码、`\end{document}` 拼成一个文件，用 pdflatex 编译，再用 pdftocairo 转成 SVG，结果写入题库旁边的 `<题库名>.figures.json`。这个文件是生成物，不要手改，但要和题库一起提交。浏览器端不运行 TeX。

- 几道题共用同一张图时，给它们的 `figure` 写相同的 `id`，只编译一次。同一个 `id` 下的 LaTeX 必须完全相同。
- 没有写 `id` 的图以题号为键。
- 图形编译时关闭了 shell escape。
- 需要 TeX Live（含 TikZ 和 pgfplots）与 poppler（提供 pdftocairo）。没有装 TeX 的话可以只跑 `python3 tools/build.py --check` 做校验，图形交给维护者编译；未编译的图在页面上会显示 LaTeX 源码。

## 4. 登记到目录

在 `banks/catalog.json` 的 `courses` 数组里添加条目。`school` 对应文件内的 `course.institution`，`title` 和 `term` 也须与题库一致。

```json
{ "id": "math2100-2027s1", "code": "MATH 2100", "title": "Real Analysis", "school": "Adelaide University", "term": "2027-s1", "bank": "2027-s1/math2100.json" }
```

`id` 要和题库文件里的 `id` 相同，`bank` 是相对于 `banks/` 的路径。可选的 `color`（1 到 5）指定课程在界面上用哪个配色位。

新学期在 `semesters` 数组里加一个对象：

```json
{
  "id": "2027-s1",
  "label": { "zh": "2027 学年第一学期", "en": "2027 Semester 1" },
  "courses": []
}
```

`default_semester` 决定首次打开时显示哪个学期，省略时取数组里最后一个。

## 5. 校验

```bash
python3 tools/build.py          # 校验全部题库，编译新增或改动过的图形
python3 tools/build.py --check  # 只校验
python3 tools/build.py --force  # 重新编译全部图形
```

脚本会检查：标识是否合法且不重复，`unit` 是否已声明，各题型的 `answer` 格式，选项标签，`$` 是否成对，填空题的空数与答案数是否一致，同名图形的代码是否一致。出错时逐条给出文件、题号和原因，返回非零退出码。

`schema/bank.schema.json` 和 `schema/catalog.schema.json` 是同一套规则的 JSON Schema，可以配到编辑器里获得补全和即时提示。

## 6. 提交前检查

1. `python3 tools/build.py` 输出 `0 error(s)`。
2. 运行 `python3 -m http.server`，在页面上把新题库的每种题型各做几道，确认公式、图形和解析都正常。
3. 题目的 `id` 和题库的 `id` 以后不再改动。要修改题目内容，直接改文字并保留原 `id`；要删除题目，直接删掉，对应的统计数据会被忽略。
4. 运行 `python3 tools/bundle.py` 更新离线包。提交 `banks/bundle.js`、题库文件、`*.figures.json` 和 `catalog.json` 的改动。
