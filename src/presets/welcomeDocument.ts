import type { DocDocument } from "../types/document";

export function createWelcomeDocument(): DocDocument {
  return {
    id: "welcome-doc",
    title: "OneDoc 智能文档工程平台方案",
    styleProfileId: "modern-report",
    updatedAt: new Date().toISOString(),
    blocks: [
      {
        type: "title",
        id: "w-title",
        text: "智能文档工程与合规交付平台方案",
      },
      {
        type: "subtitle",
        id: "w-sub",
        text: "内容语义与版式样式彻底解耦 · 一键生成零格式偏差的 Word (.docx) 文档",
      },
      {
        type: "heading",
        id: "w-h1",
        level: 1,
        numPrefix: "1. ",
        text: "建设背景与核心设计",
      },
      {
        type: "paragraph",
        id: "w-p1",
        runs: [
          {
            text: "传统通用 AI Agent 在撰写正式 Word 文档时，常因大模型直接操作复杂的 OOXML 或临时拼装脚本而导致",
          },
          {
            text: "字体混排失真、多级编号错乱、表格边框丢失与版心参数漂移",
            bold: true,
          },
          {
            text: "。OneDoc 采用“纯源 .od 语义 XML + 本机 .odtpl 样式模板规范”双层架构，让 AI 专注内容逻辑，排版规则由本地 Rust 引擎毫秒级精准编译。",
          },
        ],
      },
      {
        type: "quote",
        id: "w-q1",
        title: "快速体验提示",
        text: "尝试点击顶部栏的【样式方案】下拉框，在「现代报告」「党政机关公文 GB/T 9704」「高校学术论文」「招投标书」之间即时切换，观察页面边距、中文字体、行距、红头双线与三线表的瞬时联动变化。",
        variant: "note",
      },
      {
        type: "heading",
        id: "w-h2",
        level: 1,
        numPrefix: "2. ",
        text: "核心能力与场景矩阵",
      },
      {
        type: "heading",
        id: "w-h2-1",
        level: 2,
        numPrefix: "2.1 ",
        text: "四大典型文档场景对比",
      },
      {
        type: "table",
        id: "w-tbl1",
        caption: "表1 OneDoc 样式规范覆盖场景与排版配置",
        headers: ["文档类型", "默认版心与字体规范", "表格与编号体系", "适用场景"],
        rows: [
          [
            "现代技术报告",
            "微软雅黑 + Calibri · 1.5倍行距",
            "斑马纹表 · 1.1.1 阿拉伯编号",
            "架构方案、周报、产品白皮书",
          ],
          [
            "党政机关公文",
            "三号仿宋_GB2312 · 28磅固定行距",
            "标准网格表 · 一、/（一）/1.",
            "通知、请示、纪要、红头文件",
          ],
          [
            "高校学术论文",
            "宋体 + Times New Roman · 首行2字符",
            "标准三线表 · 学术分级编号",
            "毕业论文、期刊投稿、综述",
          ],
          [
            "招投标书方案",
            "商务深蓝视觉 · 跨页重复表头",
            "商务网格表 · 第X章结构",
            "政企投标文件、技术标书",
          ],
        ],
      },
      {
        type: "heading",
        id: "w-h3",
        level: 2,
        numPrefix: "2.2 ",
        text: "工作区与范文提取流",
      },
      {
        type: "list",
        id: "w-list1",
        ordered: true,
        items: [
          [
            { text: "左侧打开本地工作区（或点击" },
            { text: "创建示例工作区", bold: true },
            { text: "），混合管理 " },
            { text: ".od / .docx / .md / .txt / .pdf", code: true },
            { text: " 文件；" },
          ],
          [
            { text: "在【样式工作室】导入任意外部 " },
            { text: ".docx", code: true },
            { text: " 范文或 " },
            { text: ".odtpl", code: true },
            { text: " 模板包，一键安装到本机模板库；" },
          ],
          [
            {
              text: "点击画布中的任意段落，即可通过右侧 Agent 精准改写语义 XML 并逐块审核 Diff，确认后一键导出标准 ",
            },
            { text: ".docx", code: true },
            { text: " 或 PDF。" },
          ],
        ],
      },
    ],
  };
}
