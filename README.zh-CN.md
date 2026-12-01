# Research Metrics for Zotero 10

打开 Zotero，插件会在后台自动更新“我的文库”里的文献。日常只需看 **引用次数** 和 **期刊分区（SJR）** 两列。右键列表表头可以勾选这两列。点击条目，在右侧 **论文与期刊指标** 面板查看引用来源、更新日期和各学科分区。

## 安装与使用

- 在 Zotero 的“工具 → 插件”中，点击齿轮，选择“从文件安装插件”，打开 `build/research-metrics-8.2.0.xpi`。
- 增强版沿用上游插件 ID，安装后接替旧版。原来的 `GSCC:` 引用记录和 Scholar 设置继续可用。本地构建采用手动更新。
- 默认自动更新个人文库。每批最多 10 条，已有及新导入的文献都在后台查询。插件记住扫描进度，下次打开 Zotero 后继续。每轮完成后约一天重新检查一次，过去 7 天已取得开放 API 引用数的条目会跳过。两家接口都暂时不可用时自动等候再继续。
- 在插件设置里可以关闭或重新开启自动更新。旧版中明确关闭过自动更新的用户可在此开启。需要立即刷新或更新群组文库时，可以右键更新选中文献或整个分类。
- **Google 学术**保留独立的右键命令。遇到限流时，当前条目和本批余下条目会自动改查 OpenAlex 与 Crossref。等待期间再次点击也会直接查这两个来源。Google 学术要求人工验证时会给出提示。日常使用“更新引用次数与期刊指标”可直接查询开放 API。

## 能查到什么

| 指标 | 数据和匹配方式 |
| --- | --- |
| 论文引用次数 | 有 DOI 时并行查询 OpenAlex 和 Crossref，分别保留各自的计数及成功日期。汇总列使用最近成功的计数，同一批次优先显示 OpenAlex。右侧详情标明当前引用来源和日期。 |
| 无 DOI 的论文 | Crossref 按题名查询，结合作者、年份或期刊核对。未确认时再按标题独立查询 OpenAlex。多个匹配、元数据矛盾或过短的孤立标题会显示未匹配。 |
| 期刊分区 | Zotero 打开时每周自动检查新版 SCImago（SJR）年度数据。新表下载成功后，文库中已有文献会一起更新，包括升区和降区。右侧详情显示实际使用的指标年份。断网时沿用最近一次成功下载的分区表；首次安装自带 2025 年版，含 30,161 本期刊。优先按 ISSN/eISSN 匹配，其次按唯一的标准化刊名匹配。 |
| 期刊详情 | SJR 最佳分区、各学科分区、SJR 指标、期刊 H 指数、出版商和国家或地区。所有论文统一展示这一版期刊数据。JCR 和中科院分区属于其他评价体系，本版提供 SJR。 |
| 论文详情 | DOI、Crossref 参考文献数、OpenAlex 开放获取状态及主要研究主题。各来源视收录情况提供数据。 |

首次查询失败或无匹配时计数留空，已有计数继续保留；来源明确返回 0 时显示 0。开放 API 的结果使用 `Extra` 中的 `ZM Metrics v1:` 专用行保存，Google 学术查到的计数使用 `GSCC:` 行保存。更新会向所查服务发送 DOI，或检索所需的题名、作者和年份。

## 构建与验证

```sh
npm ci
npm test -- --runInBand
npm run package
```

打包使用 Python 3 标准库，也可运行 `python3 tools/package_xpi.py`。产物放在 `build/`。有 Zotero 10 的机器可用以下命令在临时配置与临时数据库中，测试安装包的菜单、分区列、详情面板和在线计数写回。

```sh
python tools/smoke_test.py "/path/to/zotero" build/research-metrics-8.2.0.xpi
```

## 数据来源

内置期刊数据引用 SCImago, (n.d.). *SJR — SCImago Journal & Country Rank [Portal]*，指标年度 2025，取得日期 2026-12-01。后续年度优先从 SCImago 获取。官网导出不可用时，插件检查公开的年度 CSV 镜像。更新分区表无需发送文库条目，也无需重新安装插件。[SCImago](https://www.scimagojr.com/) · [数据出处](src/SCImago.txt)

引用和论文元数据来自各来源的独立索引。[OpenAlex](https://help.openalex.org/api/) · [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)

本项目基于 Justin Ribeiro 等作者的 Google Scholar Citation Count，代码沿用 MPL-2.0。[上游项目](https://github.com/justinribeiro/zotero-google-scholar-citation-count) · [许可证](LICENSE)
