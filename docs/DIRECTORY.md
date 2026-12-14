# 注册选项的数据来源和边界

注册表单只提交已选中的下拉值。搜索框仅过滤候选项，服务器会用同一份目录再次核对。查询时使用本项目内的静态快照，搜索词和学籍选择无需转交第三方查询服务。年级和学校信息是用户自行选择的资料，未经学校认证。

| 内容 | 快照与处理 |
|---|---|
| 学校 | 默认 13,171 个选项。原有内地 3,240 所、香港 22 所、澳门 10 所、台湾 149 所，新增 196 个国家和地区的 9,750 个海外选项。不同校区、前身和合并后的学校可能各有条目。 |
| 学院 / 院系 | 679 所学校合计 10,846 个按校候选。其中 31 所海外学校有 312 个按校候选。另有 817 个中文、90 个英文通用候选。 |
| 专业 | 原有 1,677 个名称，补入 155 个英文专业或方向，合计 1,832 项。16 所海外学校优先显示部分本校专业或方向，未做院系到专业的强制绑定。 |
| 年级 | 按入学年份列出当年至 2000 级，按北京时间每年更新。已有账号的旧年级文字原样保留。 |

## 海外院校怎么选

注册和首次激活使用同一个目录。可先选国家或地区，也可直接输入校名。未选地区时下拉框最多同时显示 180 个结果，继续输入即可缩小范围。选定地区后可浏览该地区的全部条目。搜索忽略大小写、常见标点及拉丁字母重音。部分院校另有中文检索词及常用缩写，如 UNSW、MIT、EPFL。选中后保存目录里的正式选项，搜索词不写入资料。

搜索「阿德莱德」或「Adelaide」时，请按学籍区分 Adelaide University、University of Adelaide 和 University of South Australia。以 Adelaide University 为例，搜索 CSIT 可选 School of Computer Science and Information Technology，搜索 AIML 也能找到研究所。专业可选 Computer Science，或按实际方向选 Artificial Intelligence and Machine Learning。院系栏目包含学部、学院、系和部分研究机构。通用名称只供自报资料选择，不能据此推断某校开设了对应专业。

## 海外数据来源与更新

- 校名来自 [Hipo 的目录快照](https://github.com/Hipo/university-domains-list/tree/90b1067126ef2726fb087b965dae5991a5a9777b)，保留名称和地区码，按 [MIT 授权](../server/data/LICENSE-hipo)分发。剔除了与现有地区重复的来源和部分明显非高校条目，处理大小写重复、异地同名和常用名称，补入合并后的新校。该数据包括研究机构、学院及历史名称，不能用作学历认证、排名或最新在招学校名册。
- [海外校名索引](../server/data/overseas-schools.json)可用 `python3 tools/import_overseas.py /path/to/world_universities_and_domains.json` 重建。更新时需核对更名、旧资料兼容和同名条目，运行目录测试后再发布。
- [院系、专业和别名](../server/data/overseas-options.json)包含各校资料来源链接、人工整理的常见专业和院系名称。中文译名与缩写用于辅助搜索，未覆盖所有高校。学校官网会更新，候选并非专业、招生单位的完整对照。可参考[阿德莱德大学院系](https://adelaide.edu.au/about/colleges-schools/)、[计算机科学专业](https://adelaide.edu.au/study/degrees/bachelor-of-computer-science/)和 [AIML](https://adelaide.edu.au/research/australian-institute-for-machine-learning/about-australian-institute-for-machine-learning/)。
- 正式账号站的目录与本地演示使用同一份快照。运行时无需查询外站。切换学校会清空原院系，普通用户及站长仍按同一套选项校验。

## 数据说明

- [教育部 2026 年全国高等学校名单](https://www.moe.gov.cn/jyb_xxgk/s5743/s5744/A03/202606/t20260618_1441074.html)包含普通高校 2,952 所和成人高校 244 所。内地校名从 [Roy Tian 的 cn-universities](https://github.com/roy-tian/cn-universities) 提取，另含该项目整理的 44 所军队院校。[MIT 授权](../server/data/LICENSE-cn-universities)。
- 香港采用[香港教育局院校名单](https://www.edb.gov.hk/sc/edu-system/postsecondary/local-higher-edu/institutions/index.html)的本地学位颁授院校。澳门采用[高等院校基本资料](https://mirror1.dsedj.gov.mo/dsedj/stati/2024/c/edu_num24_part5.pdf)。台湾参考[大专校院校务资讯公开](https://udb.moe.edu.tw/udata/Index)和[学年度大专校院一览表](https://udb.moe.edu.tw/ulist/)，保留学校常用名，去除学校财团法人前缀，统一为简体检索。南华大学以湖南、台湾区分。
- [教育部 2026 年本科专业目录](https://www.moe.gov.cn/srcsite/A08/moe_1034/s3882/202604/t20260427_1434931.html)的专业名称通过 [cn-major-catalog](https://github.com/jinay-dadi/cn-major-catalog) 和其上游 [cn-undergrad-major-explorer-2026](https://github.com/sylartsui/cn-undergrad-major-explorer-2026) 的结构化数据提取，仅保留名称。
- [hlws/major-guide](https://github.com/hlws/major-guide) 整理的高职专科和研究生名称已去重，保存在 [vocational-graduate.json](../server/data/vocational-graduate.json)，该部分沿用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh)。
- [y4580482/0854-kaoyan-selector](https://github.com/y4580482/0854-kaoyan-selector) 的 `catalog_merged.json` 汇总了 2026 届研招网与 2027 届掌上考研数据。按学校全名匹配，拆分并过滤院系名称，去除多数非院系和截断条目。通用名单选取多校出现的名称并补入部分职业院校常用名称。[MIT 授权](../server/data/LICENSE-kaoyan)。研究生招生单位和本科院系可能不同，不能当作全国逐校完整名录。

## 补充缺项

注册前就可以点击「学校或院系缺失？申请补充」，填写学校全称、缺失院系和学校官网资料链接。新增学校可暂时留空院系。这里的文字只用于申请，注册时仍须从下拉框选择。登录后也可在「个人主页 → 账户与安全」申请并在「我的反馈」查看回复。访客申请不关联账号，通过后刷新注册页可见。

站长在「个人主页 → 待处理反馈」核实资料后选择「采纳并加入目录」或「未采纳」，填写处理意见。通过的学校和院系会写入当前实例的数据库，立即加入目录且重启后保留。申请链接由用户提供，请独立核对来源。审核不会修改其他站点或仓库中的名单。

如需在默认数据包中补充专业或共享已核实的学校和院系，管理者可编辑 [additions.json](../server/data/additions.json)，将校名作为 `schools` 的键，院系列表作为值。已有学校会合并去重，全新校名会增加学校候选。通用专业名称加到 `majors` 数组。重启或重新部署账号服务后生效。变更只添加可选项，既有资料保留原来所选的文字。

普通用户遇到缺项时，请只向维护者提供学校官网和缺失选项名称，勿附上学号、证件、密码或个人资料截图。不要为了完成注册而选择不实信息。
