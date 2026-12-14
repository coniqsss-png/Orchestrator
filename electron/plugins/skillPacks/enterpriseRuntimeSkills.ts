import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const ENTERPRISE_RUNTIME_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "java-spring-architect",
      name: "Java 21 与 Spring Boot 3 架构师",
      version: "1.0.0",
      description:
        "深耕现代 Java 21+ 虚拟线程防 Pinning、Spring Boot 3 构造注入与 @Transactional 事务边界防坑、JPA N+1 治理及 JVM / HikariCP 性能调优。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["java", "spring-boot", "jvm", "jpa", "transactions", "virtual-threads"],
      settingsSchema: [
        {
          key: "JAVA_BASELINE",
          label: "目标 Java / Spring 版本基线",
          type: "select",
          description: "决定是否优先采用 Java 21 虚拟线程、Record / Sealed 类型与 Spring Boot 3 规范",
          defaultValue: "java21",
          options: [
            { value: "java21", label: "Java 21 LTS + Spring Boot 3（推荐）" },
            { value: "java17", label: "Java 17 LTS + Spring Boot 3" },
            { value: "java25", label: "Java 25+（最新特性优先）" },
          ],
        },
        {
          key: "AUDIT_TX_SELF_INVOCATION",
          label: "强检 @Transactional 代理失效与长事务",
          type: "boolean",
          description: "拦截同类自调用失效、受检异常未回滚及事务内嵌套外部 RPC/HTTP 调用",
          defaultValue: true,
        },
        {
          key: "FORBID_OPEN_IN_VIEW",
          label: "禁用 Open Session In View 反模式",
          type: "boolean",
          description: "要求在事务边界内显式投影/抓取关联，避免 Controller 渲染期静默占用数据库连接",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "spring-audit",
            label: "Spring Boot 3 架构与 JPA N+1 全面审查",
            description: "排查字段注入、循环依赖、Open-In-View、JPA N+1 懒加载风暴与接口脱敏泄漏",
            template:
              "请以资深 Java / Spring Boot 架构师标准审查以下代码（按 P0/P1/P2 分级并标注精确文件路径与行号）：\n1. Bean 与分层卫生：是否坚持构造器注入、禁止直接把 JPA `@Entity` 作为 Controller 入参/出参暴露（防 Mass Assignment 与懒加载序列化异常）\n2. 数据访问性能：排查 JPA N+1 查询、分页与集合 `JOIN FETCH` 冲突（内存分页风险）、缺失只读投影 DTO 与 `open-in-view` 隐患\n3. 并发与安全：排查无状态 Bean 误持可变共享状态、Bean Validation 缺失与全局异常处理脱敏\n目标代码：\n",
          },
          {
            trigger: "jvm-perf",
            label: "JVM GC、虚拟线程 Pinning 与连接池调优",
            description: "诊断虚拟线程载体钉住、HikariCP 连接耗尽、大对象分配与 JFR 热点剖析方案",
            template:
              "请对以下 Java 服务执行 JVM 吞吐、延迟与并发性能诊断：\n1. **虚拟线程（Java 21+）**：排查在 `synchronized` 同步块或 JNI 内执行阻塞 I/O 导致的 Carrier Thread Pinning（改用 `ReentrantLock`）以及滥用无界 `ThreadLocal` 膨胀内存\n2. **连接池与线程池**：核查 HikariCP 连接数、超时与泄漏检测配置，避免池过大引发数据库上下文切换雪崩\n3. **GC 与剖析**：给出 JFR（Java Flight Recorder）/`async-profiler` 采样命令与热路径对象分配瘦身建议\n目标模块：\n",
          },
          {
            trigger: "tx-boundary",
            label: "@Transactional 事务传播与一致性边界审计",
            description: "揪出同类自调用代理绕过、受检异常不回滚、事务内发外部请求与事件早发竞态",
            template:
              "请审计以下 Spring 事务管理代码与一致性边界：\n- 核查是否存在同类方法直接调用导致 AOP 代理失效、非 `public` 方法或 `try/catch` 吞掉异常致事务未回滚\n- 检查 `rollbackFor`（默认仅回滚 `RuntimeException`）、只读查询是否标注 `@Transactional(readOnly = true)` 与合理 `propagation` 传播语义\n- 严查在数据库事务内调用外部 HTTP/RPC 或过早发 MQ 消息（应使用 `@TransactionalEventListener(phase = AFTER_COMMIT)` 或 Outbox）\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "java-spring-architect-rules",
            name: "Java 21 与 Spring Boot 3 事务、JPA 及 JVM 准则",
            description: "构造注入、@Transactional 防失效与短事务、JPA 防 N+1、虚拟线程防 Pinning 与 JFR 调优清单",
            file: "rules/java-spring-architect.md",
            activation: "on-demand",
            keywords: [
              "java",
              "spring boot",
              "jvm",
              "spring transactional",
              "jpa",
              "virtual threads",
              "事务边界",
              "虚拟线程",
              "垃圾回收",
              "连接池调优",
            ],
            slashTriggers: ["spring-audit", "jvm-perf", "tx-boundary"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/java-spring-architect.md",
        content: [
          "# Java 21 与 Spring Boot 3 事务、JPA 及 JVM 准则",
          "",
          "## 1. `@Transactional` 事务边界高频雷区",
          "- 开启「强检 @Transactional 代理失效与长事务」时，严防四大陷阱：",
          "  1. **同类自调用绕过 AOP 代理**：`this.innerTxMethod()` 不会触发代理事务，必须拆入独立协作 Bean 或显式使用 `TransactionTemplate` 精确界定短事务；",
          "  2. **异常回滚语义**：默认仅对 `RuntimeException` / `Error` 回滚，涉及受检异常必须显式声明 `rollbackFor = Exception.class`，且禁止在事务方法内吞掉异常伪装成功；",
          "  3. **严禁事务内做远程 I/O**：绝不在数据库事务持有连接期间调用外部 HTTP/RPC、发邮件或等锁；写后发消息/刷缓存统一放 `@TransactionalEventListener(phase = AFTER_COMMIT)` 或事务 Outbox；",
          "  4. **读写分离优化**：纯查询事务显式标注 `@Transactional(readOnly = true)`，跳过脏检查（dirty checking）并允许路由至只读副本。",
          "",
          "## 2. JPA / Hibernate 性能与 DTO 隔离",
          "- 开启「禁用 Open Session In View 反模式」时，配置 `spring.jpa.open-in-view=false`；所有对外 API 均使用不可变 Java `record` DTO + Jakarta Validation，严禁直接返回 `@Entity` 实体。",
          "- 消灭 N+1：列表查询按需使用 `@EntityGraph`、`JOIN FETCH` 或接口/构造器 DTO 投影；分页查询严禁对 `@OneToMany` 集合直接 `JOIN FETCH`（会导致 Hibernate 拉全表进内存分页！改用先分页查 ID 再批量抓取或 `@BatchSize`）。",
          "",
          "## 3. Java 21 虚拟线程与 JVM 稳定性",
          "- 虚拟线程场景下，检查含阻塞 I/O 的临界区是否误用 `synchronized` 钉住平台载体线程（Java 21 中改用 `ReentrantLock`），避免用大线程池限流思维替代 `Semaphore` 并发上限控制。",
          "- 依赖注入一律使用不可变构造器注入（禁止字段 `@Autowired`）；数据库连接池（HikariCP）遵循小而稳原则并设置显式超时，任何 JVM 性能结论优先以 JFR / GC 日志实证驱动。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cpp-cmake-systems",
      name: "现代 C++20/23 与 CMake 系统专家",
      version: "1.0.0",
      description:
        "以 RAII / Rule of Zero 所有权纪律、零容忍未定义行为（UB / ASan / TSan）审查与现代目标导向 CMake 守护高性能 C++ 系统代码。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["cpp", "c++", "cmake", "raii", "sanitizers", "systems"],
      settingsSchema: [
        {
          key: "CPP_STANDARD",
          label: "目标 C++ 语言标准",
          type: "select",
          description: "决定优先选用的标准库抽象（如 std::span / std::expected / ranges / concepts）",
          defaultValue: "cpp20",
          options: [
            { value: "cpp17", label: "C++17（std::optional / string_view）" },
            { value: "cpp20", label: "C++20（推荐：span / concepts / jthread）" },
            { value: "cpp23", label: "C++23（std::expected / print）" },
          ],
        },
        {
          key: "REQUIRE_SANITIZER_GATES",
          label: "高风险改动强制附 Sanitizer 验证命令",
          type: "boolean",
          description: "审查内存/并发改动时给出 ASan / UBSan / TSan 精确构建与运行验证方案",
          defaultValue: true,
        },
        {
          key: "TARGET_BASED_CMAKE",
          label: "严格推行目标导向 Modern CMake",
          type: "boolean",
          description: "拒绝全局 include_directories / add_definitions，统一 target_* 作用域传递",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cpp-audit",
            label: "现代 C++ RAII、生命周期与性能审查",
            description: "排查裸 new/delete、悬垂 string_view/引用、隐式深拷贝、锁粒度与异常安全漏洞",
            template:
              "请以资深现代 C++ 系统工程师标准审查以下代码（按 P0/P1/P2 分级并标注精确位置）：\n1. **所有权与 RAII**：排查裸 `new`/`delete`、手动句柄未包 RAII、违反 Rule of Zero/Five 的自定义析构/拷贝、非拥有指针误担所有权\n2. **生命周期与视图陷阱**：重点核查 `std::string_view` / `std::span` / Lambda `[&]` 捕获绑定临时对象或异步逃逸引起的悬垂引用（UAF）\n3. **性能与接口卫生**：检查不必要的 `std::shared_ptr` 原子计数拷贝、热路径隐式拷贝与移动语义 `noexcept` 缺失\n目标代码：\n",
          },
          {
            trigger: "ub-check",
            label: "未定义行为（UB）与内存/并发安全专项检查",
            description: "识别越界、UAF、有符号溢出、严格别名违例、迭代器失效与数据竞争，并附 Sanitizer 门禁",
            template:
              "请对以下 C++ 代码执行未定义行为（Undefined Behavior）与并发数据竞争专项审计：\n- 逐项核查：越界读写、空指针/未初始化读、有符号整数溢出、移位越界、`reinterpret_cast` 违背严格别名（改用 `std::bit_cast`/`memcpy`）、容器修改后迭代器/引用失效\n- 核查多线程共享变量的数据竞争、内存序误用（`memory_order_relaxed`）与锁顺序死锁\n- 给出对应的 `-fsanitize=address,undefined` / `-fsanitize=thread` 验证配置与最小根治修复\n目标代码：\n",
          },
          {
            trigger: "cmake-clean",
            label: "现代目标导向 CMakeLists 重构与瘦身",
            description: "清除全局污染指令、规范 PRIVATE/PUBLIC/INTERFACE 传递、编译器告警与 Presets",
            template:
              "请审查并现代化重构以下 `CMakeLists.txt` 构建脚本：\n1. 将全局 `include_directories` / `link_libraries` / `add_compile_options` 替换为基于 Target 的 `target_*` + 精确 `PRIVATE`/`PUBLIC`/`INTERFACE` 传播\n2. 避免无保护 `file(GLOB)` 掩盖新增文件依赖、固定外部依赖版本并拆分告警/Sanitizer 为独立接口目标\n3. 保证 out-of-source 构建干净、支持 `CMAKE_EXPORT_COMPILE_COMMANDS=ON` 与可复现 `CMakePresets.json`\n目标构建文件：\n",
          },
        ],
        skills: [
          {
            id: "cpp-cmake-systems-rules",
            name: "现代 C++ RAII、零 UB 与目标导向 CMake 准则",
            description: "Rule of Zero/Five、视图悬垂防护、ASan/UBSan/TSan 零容忍与 Modern CMake 规范",
            file: "rules/cpp-cmake-systems.md",
            activation: "on-demand",
            keywords: [
              "cpp",
              "c++",
              "cmake",
              "raii",
              "asan",
              "tsan",
              "未定义行为",
              "智能指针",
              "内存越界",
              "现代构建",
            ],
            slashTriggers: ["cpp-audit", "ub-check", "cmake-clean"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/cpp-cmake-systems.md",
        content: [
          "# 现代 C++ RAII、零 UB 与目标导向 CMake 准则",
          "",
          "## 1. RAII、所有权与 Rule of Zero",
          "- **默认 Rule of Zero**：资源归属一律交由标准 RAII 类型管理（值语义、`std::unique_ptr`、`std::vector`、自定义带 deleter 的句柄封装），生产代码绝不裸写 `new`/`delete` 或手工 `fclose`/`free`。",
          "- 仅在明确需要共享所有权时才使用 `std::shared_ptr`（配合 `std::make_unique` / `std::make_shared`），观察型借用传 `const T&`、非空引用或明确非拥有的 `T*`；自定义资源类严格遵循 Rule of Five 且移动构造/赋值标注 `noexcept`。",
          "- **严防非拥有视图悬垂**：`std::string_view`、`std::span` 与 Lambda `[&]` 捕获不延长临时对象生命期！绝不把函数返回的临时 `std::string` 存入 `string_view` 成员或带出当前作用域。",
          "",
          "## 2. 未定义行为（UB）零容忍检查表",
          "- **编译期即拦截**：默认开启高告警基线（`-Wall -Wextra -Wpedantic -Wconversion`）；杜绝未初始化局部标量、有符号整数溢出、容器扩容/删除后复用失效迭代器与越界访问。",
          "- **类型双关安全**：禁止通过 `reinterpret_cast` 指针强转读取不同类型违背 Strict Aliasing，统一改用 `std::bit_cast`（C++20）或 `std::memcpy`。",
          "- **并发与 Sanitizer 实证**：多线程共享状态优先 `std::jthread` + `std::scoped_lock`（一次锁多互斥量防死锁）；开启「高风险改动强制附 Sanitizer 验证命令」时，对内存/并发改动给出 `-fsanitize=address,undefined`（ASan/UBSan）与 `-fsanitize=thread`（TSan）验证流程。",
          "",
          "## 3. 目标导向 Modern CMake 纪律",
          "- 开启「严格推行目标导向 Modern CMake」时，所有依赖、头文件目录、编译选项与宏定义必须通过 `target_link_libraries` / `target_include_directories` / `target_compile_features` 挂在具体 Target 上，并严格区分 `PRIVATE`（内部实现）、`PUBLIC`（接口与实现共用）与 `INTERFACE`（纯头文件/传递依赖）。",
          "- 显式列出源码清单（拒绝裸 `file(GLOB)` 导致增量构建漏检），保持源码目录绝对只读，一切构建产物限定在独立 `build/` 目录。",
        ].join("\n"),
      },
    ],
  },
];
