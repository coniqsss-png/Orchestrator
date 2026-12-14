import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const WEBRTC_AND_DOC_EXPORT_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "webrtc-audio-video-pro",
      name: "WebRTC 实时音视频与媒体轨道专家",
      version: "1.0.0",
      description:
        "护航 WebRTC 礼貌协商（Perfect Negotiation）、ICE/STUN/TURN 穿透与凭据安全、跨浏览器编解码回退、自适应码率及媒体轨道彻底释放防摄像头常亮泄漏。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["webrtc", "ice", "turn", "sdp", "audio-video", "realtime"],
      settingsSchema: [
        {
          key: "WEBRTC_TOPOLOGY",
          label: "实时音视频拓扑形态",
          type: "select",
          description: "区分 1v1 点对点直连与多人会议 SFU 媒体服务器架构",
          defaultValue: "sfu",
          options: [
            { value: "p2p", label: "1v1 P2P 直连（Perfect Negotiation）" },
            { value: "sfu", label: "多人房间 SFU（Simulcast / SVC，推荐）" },
          ],
        },
        {
          key: "REQUIRE_TURN_FALLBACK",
          label: "生产环境强制配置 TURN 穿透兜底",
          type: "boolean",
          description: "确保对称 NAT 与严格企业防火墙用户可通过 TLS/443 TURN 稳定连通",
          defaultValue: true,
        },
        {
          key: "STRICT_TRACK_CLEANUP",
          label: "强制核查音视频轨道与 PeerConnection 彻底释放",
          type: "boolean",
          description: "防止挂断或卸载后摄像头红灯常亮、麦克风被占用与内存泄漏",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "webrtc-debug",
            label: "WebRTC 建连失败、黑屏与弱网断流诊断",
            description: "排查信令 glare 冲突、候选乱序到达、编解码不匹配、自动播放策略拦截与 getStats 瓶颈",
            template:
              "请对以下 WebRTC 信令与 `RTCPeerConnection` 代码执行故障诊断：\n1. **协商与信令竞态**：排查双方同时发 Offer 造成的 Glare 冲突（是否采用 Perfect Negotiation 礼貌/非礼貌角色）、远端 ICE 候选早于 `setRemoteDescription` 到达丢失\n2. **画面与声音异常**：核查浏览器自动播放策略拦截（`play()` 拒绝、`muted` + `playsInline`）、编解码器协商回退（H.264 / VP8 / VP9 / AV1）\n3. **观测证据**：指导采集 `chrome://webrtc-internals` 与 `pc.getStats()` 关键指标（丢包、RTT、抖动、可用出站带宽、冻结帧）\n目标代码或现象：\n",
          },
          {
            trigger: "ice-turn",
            label: "ICE / STUN / TURN 穿透与短期凭据安全设计",
            description: "排查对称 NAT 建连超时、静态 TURN 密码泄露、ICE Restart 切网恢复与 443/TLS 兜底",
            template:
              "请审查或设计以下 WebRTC ICE / STUN / TURN 网络穿透方案：\n- 核查是否同时具备 STUN 与生产可用 TURN（含 `turns:` TCP/443 兜底穿透企业防火墙），并采用**服务端动态下发短效 HMAC 临时凭据**（严禁前端硬编码永久 TURN 账密）\n- 检查移动切网（Wi-Fi <-> 5G）或 `iceConnectionState === \"failed\"` 时是否正确触发 `restartIce()` 优雅恢复\n- 限制过多冗余 STUN 服务器拖慢候选收集速度\n当前配置：\n",
          },
          {
            trigger: "media-track",
            label: "音视频采集、轨道替换与防泄漏释放审计",
            description: "核查设备切换无重协商 replaceTrack、摄像头/麦克风权限兜底、Simulcast 分层与彻底 stop()",
            template:
              "请审计以下 `getUserMedia` / `getDisplayMedia` 与媒体轨道管理代码：\n1. 挂断、切设备、用户点击浏览器停止共享（`track.onended`）与组件卸载时，是否对所有 `MediaStreamTrack` 调用 `track.stop()`、清空 `video.srcObject = null` 并关闭 `RTCPeerConnection`\n2. 切换摄像头/麦克风或静音是否优先使用 `sender.replaceTrack(...)` / `track.enabled` 避免昂贵全量重协商\n3. 核查采集约束降级（高分辨率失败回退标准清晰度）、回声消除/降噪与多路码率自适应（Simulcast）\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "webrtc-audio-video-pro-rules",
            name: "WebRTC 协商、ICE/TURN 穿透与媒体轨道生命周期准则",
            description: "Perfect Negotiation 防 Glare、短效 TURN 443 兜底、ICE 重启、replaceTrack 与零泄漏轨道释放清单",
            file: "rules/webrtc-audio-video-pro.md",
            activation: "on-demand",
            keywords: [
              "webrtc",
              "ice",
              "turn",
              "stun",
              "sdp",
              "mediastream",
              "音视频通话",
              "实时媒体",
              "轨道释放",
              "自适应码率",
            ],
            slashTriggers: ["webrtc-debug", "ice-turn", "media-track"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/webrtc-audio-video-pro.md",
        content: [
          "# WebRTC 协商、ICE/TURN 穿透与媒体轨道生命周期准则",
          "",
          "## 1. 稳健信令与 Perfect Negotiation",
          "- **终结 Glare 竞态**：双向可发起重协商的场景严格采用标准 **Perfect Negotiation** 模式（显式区分 `polite` / `impolite` 角色，在 `makingOffer` / `signalingState !== \"stable\"` 时礼貌端自动回滚冲突 Offer），彻底消灭双方同时重协商死锁。",
          "- **缓冲早到 ICE 候选**：对端 ICE Candidate 可能在 `setRemoteDescription` 完成前抵达，必须在远端描述就绪前入队列缓冲，设置完成后按序 `addIceCandidate` 清空。",
          "",
          "## 2. ICE / TURN 穿透与短期凭据安全",
          "- 开启「生产环境强制配置 TURN 穿透兜底」时：仅靠免费 STUN 无法穿透对称 NAT 与企业代理（往往导致 15–20% 真实用户永远黑屏）；生产必须部署含 `turns:`（TCP 443）的 TURN 中继，且凭据通过服务端按会话动态签发短效 HMAC-SHA1 临时凭证，**严禁在前端静态写死长期 TURN 密码**。",
          "- 监听 `iceconnectionstatechange` / `connectionstatechange`：进入 `disconnected` 短暂容忍，进入 `failed` 或网络切换时触发 `pc.restartIce()` 自动恢复，并用 `pc.getStats()` 实证定位丢包、码率受限与编解码瓶颈。",
          "",
          "## 3. 媒体轨道零泄漏与自适应码率",
          "- 开启「强制核查音视频轨道与 PeerConnection 彻底释放」时：离开房间、出错中止或组件卸载必须在 `finally` 逐一执行：(1) 遍历所有本地/远端 `stream.getTracks()` 调用 `track.stop()`（确保摄像头指示灯立刻熄灭）；(2) 置空 `videoEl.srcObject = null`；(3) 解绑全部事件监听并调用 `pc.close()`。",
          "- 切换摄像头、麦克风或开关屏幕共享优先使用 `RTCRtpSender.replaceTrack()` 避免重新建连；静音控制优先 `track.enabled = false`；监听屏幕共享 `track.onended` 处理用户点击系统原生“停止共享”按钮。",
          "- 多人会议优先开启 Simulcast / SVC 分层编码与弱网优先保音频、降视频帧率/分辨率策略；远端 `<video>` 正确设置 `playsInline` 并优雅处理浏览器自动播放拦截提示。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "pdf-excel-doc-exporter",
      name: "PDF / Excel / CSV 安全文档导出专家",
      version: "1.0.0",
      description:
        "严防 CSV/Excel 公式注入（=+-@ 开头恶意单元格）、解决中文 Excel 打开乱码（UTF-8 BOM）、攻克打印/PDF 分页断行并落地低内存流式大文件导出。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["pdf", "csv", "excel", "export", "streaming", "security"],
      settingsSchema: [
        {
          key: "CSV_EXCEL_COMPAT",
          label: "CSV 中文 Excel 兼容策略",
          type: "select",
          description: "控制导出 CSV 时是否自动前置 UTF-8 BOM 以防桌面 Excel 中文乱码",
          defaultValue: "utf8-bom",
          options: [
            { value: "utf8-bom", label: "前置 UTF-8 BOM (\\uFEFF) 兼容中文 Excel（推荐）" },
            { value: "utf8-plain", label: "纯 UTF-8 无 BOM（仅面向程序/数仓消费）" },
          ],
        },
        {
          key: "SANITIZE_CSV_FORMULA",
          label: "强制拦截 CSV/Excel 公式注入 (=+-@)",
          type: "boolean",
          description: "对以 =、+、-、@、Tab 或回车开头的不可信文本单元格自动安全中和，防电子表格命令执行",
          defaultValue: true,
        },
        {
          key: "STREAM_LARGE_EXPORTS",
          label: "万行以上导出强制流式分批与上限保护",
          type: "boolean",
          description: "禁止把数十万行一次性拼成巨型字符串或全量对象数组导致服务端 OOM",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "pdf-layout",
            label: "打印样式与 HTML-to-PDF 分页排版调优",
            description: "解决表格跨页腰斩、孤寡标题、中文字体缺失豆腐块、页眉页脚页码与无头浏览器并发内存控制",
            template:
              "请优化或设计以下打印样式（`@media print`）或服务端 HTML-to-PDF（Playwright / Puppeteer / WeasyPrint）导出方案：\n1. **分页与表格完整**：使用 `@page` 边距、`break-inside: avoid` 护住卡片/表格行、`thead { display: table-header-group; }` 跨页自动重复表头、`break-after: avoid` 防孤立标题\n2. **字体与确定性**：确保中文字体打包内嵌（零豆腐块乱码）、等待 `document.fonts.ready` 与图片加载完毕再导出\n3. **安全与并发**：拦截不可信用户输入注入 HTML/SSRF（禁用外链或严格白名单），限制无头浏览器并发池并确保异常关闭 Page 防僵尸进程\n目标模板/代码：\n",
          },
          {
            trigger: "csv-safe",
            label: "CSV / XLSX 安全转义、防公式注入与中文防乱码审计",
            description: "严格 RFC 4180 引号转义、防御 =+-@ 公式注入、UTF-8 BOM 中文兼容与长数字防科学计数法",
            template:
              "请审计或重写以下 CSV / Excel（XLSX）导出代码：\n- **防公式注入（CSV Injection）**：中和所有以 `=`、`+`、`-`、`@`、`\\t`、`\\r`（含前导空白后）开头的用户输入字符串单元格（注意负数纯数值列按真实数字类型区分）\n- **RFC 4180 与中文兼容**：正确处理含逗号、双引号（双写 `\"\"`）与换行的单元格，前置 `\\uFEFF` UTF-8 BOM 避免桌面 Excel 中文乱码，长订单号/身份证号防被 Excel 截断为科学计数法\n- **响应头安全**：规范 RFC 5987 `Content-Disposition` 中文文件名编码与 `X-Content-Type-Options: nosniff`\n目标代码：\n",
          },
          {
            trigger: "export-stream",
            label: "大数据集低内存流式导出与异步任务设计",
            description: "用游标分页 + Node Stream/AsyncGenerator 背压写出大导出，防止服务端内存爆涨与 HTTP 超时",
            template:
              "请为以下大表导出功能（万级至百万级行）设计零 OOM 的流式或异步导出方案：\n1. **流式写出**：结合数据库主键游标分批读取（绝不一次性 `SELECT *` 全量进内存）+ 流式 CSV/XLSX Writer（respect backpressure）边查边写，响应客户端断连立即中止查询\n2. **超大异步化**：超过同步秒级阈值的导出改走异步后台作业 -> 写入私有对象存储 -> 短效签名链接下载 + 自动过期清理\n3. 校验租户权限边界与单次导出行数/时间窗硬上限\n导出场景：\n",
          },
        ],
        skills: [
          {
            id: "pdf-excel-doc-exporter-rules",
            name: "PDF 分页排版、CSV 防公式注入与流式大导出准则",
            description: "防 =+-@ 公式注入、UTF-8 BOM 防中文乱码、RFC 4180 严谨转义、PDF 分页不腰斩与零 OOM 流式导出清单",
            file: "rules/pdf-excel-doc-exporter.md",
            activation: "on-demand",
            keywords: [
              "pdf",
              "csv",
              "excel",
              "xlsx",
              "utf-8 bom",
              "formula injection",
              "分页打印",
              "公式注入",
              "表格导出",
              "流式导出",
            ],
            slashTriggers: ["pdf-layout", "csv-safe", "export-stream"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/pdf-excel-doc-exporter.md",
        content: [
          "# PDF 分页排版、CSV 防公式注入与流式大导出准则",
          "",
          "## 1. CSV / Excel 安全转义与中文防乱码底线",
          "- 开启「强制拦截 CSV/Excel 公式注入 (=+-@)」时：凡用户可控字符串单元格（剔除前导空白后）以 `=`、`+`、`-`、`@`、`\\t` 或 `\\r` 开头，必须前置单引号 `'` 中和（如 `\"'=SUM(A1:A2)\"`），彻底杜绝导出的报表在财务/运营电脑的 Excel 中执行恶意公式或外泄数据；真实数值列（如 `-12.50`）仅在明确为受控数字类型时保留数值。",
          "- **严格 RFC 4180**：绝不用 `.join(\",\")` 裸拼 CSV！凡含 `,`、`\"`、`\\r`、`\\n` 的值必须整体双引号包裹且内部 `\"` 双写为 `\"\"`。",
          "- **中文 Excel 零乱码**：面向桌面 Excel 打开的 CSV 在首字节写入 UTF-8 BOM（`\\uFEFF`）；超过 15 位的订单号、银行卡号、长 ID 在 XLSX 中显式设为文本单元格类型，防止 Excel 静默把末尾数字抹零变成科学计数法。",
          "- 下载响应头同时提供 ASCII fallback 与 RFC 5987 UTF-8 文件名（`Content-Disposition: attachment; filename=\"export.csv\"; filename*=UTF-8''...`）并配 `X-Content-Type-Options: nosniff`。",
          "",
          "## 2. 打印与 HTML-to-PDF 分页纪律",
          "- 通过 `@page { size: A4; margin: ...; }` 控版心；卡片与表格行加 `break-inside: avoid`，标题加 `break-after: avoid` 防孤立留在页底，长表配 `thead { display: table-header-group; }` 自动每页重复表头。",
          "- 无头浏览器渲染 PDF 必须预装/内嵌中文字体防豆腐块、显式等待字体与图片完成、隔离不可信 HTML 防 SSRF 读取内网/本机 `file://`，并设硬并发池上限与 `try/finally` 必关 Page。",
          "",
          "## 3. 零 OOM 流式大导出",
          "- 开启「万行以上导出强制流式分批与上限保护」时：严禁 `rows = await db.findAll(); res.send(toCsv(rows))` 把全表拉入内存！统一采用主键游标分批读取 + 流式写入（尊重 `drain` 背压）+ 客户端断连 `AbortSignal` 即时止损；超大图/超十万行转异步队列生成后提供短效私有下载链接。",
        ].join("\n"),
      },
    ],
  },
];
