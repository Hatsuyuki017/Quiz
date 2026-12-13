# 注册选项的数据来源和边界

注册表单只提交已选中的下拉值。搜索框仅过滤候选项，服务器会用同一份目录再次核对。查询时使用本项目内的静态快照，搜索词和学籍选择无需转交第三方查询服务。年级和学校信息是用户自行选择的资料，未经学校认证。

| 内容 | 快照与处理 |
|---|---|
| 学校 | 共 3,421 个选项。内地 3,240 所，香港 22 所，澳门 10 所，台湾 149 所。保留内地成人高校及补充军队院校。学校更名、合并和校区差异可能造成缺项。 |
| 学院 / 院系 | 在 648 所学校下有 10,534 个按校整理的候选，包含中国海洋大学的海德学院，另有 817 个通用候选。优先显示与所选学校匹配的招生单位。其余候选明确标为通用，无法证明该校确实设有此院系。 |
| 专业 | 1,677 个去重名称。以 2026 年普通本科 883 个名称为主，补入 2021 年高职专科和 2022 年研究生目录名称。未按学校或学院核验具体开设情况。 |
| 年级 | 按入学年份列出当年至 2000 级，按北京时间每年更新。已有账号的旧年级文字原样保留。 |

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
