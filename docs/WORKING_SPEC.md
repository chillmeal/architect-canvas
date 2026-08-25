Этот документ является рабочим техническим заданием для coding-agent, который будет дорабатывать существующий проект architect-canvas.
Задача агента — НЕ переписать проект с нуля, а эволюционно привести текущую реализацию аудита архитектуры к минимальному, стабильному и демонстрируемому MVP.
В проекте уже существует рабочая база, и часть механики аудита реализована. На рабочей версии удалось добиться важного результата:
- CLI-агент анализирует реальный repository;
- на тестовой функциональной подсистеме удалось обнаружить 18 из 18 реальных сервисов;
- backend умеет запускать локальный CLI-agent;
- результат CLI передаётся через JSON-файл;
- существует pipeline нормализации/маппинга/валидации/сборки графа.
При этом текущая реализация НЕ считается готовой:
- связи между сервисами фактически не удалось стабильно построить;
- иерархия АС → ФП → сервисы не формируется как системная структура;
- найденные сервисы визуально находятся внутри ФП, но backend/domain-модель не обязана понимать эту принадлежность корректно;
- snapshot/version history не доведены до рабочего пользовательского сценария;
- выбор предыдущей версии графа в UI не работает как законченная функция;
- validator ранее отбрасывал почти весь полезный результат, поэтому часть validation pipeline была отключена;
- audit pipeline перегружен большим количеством последовательных decision points;
- один плохой факт/edge потенциально способен блокировать публикацию полезного графа;
- CLI-agent нестабилен между запусками;
- текущий код не должен считаться эталоном архитектуры только потому, что он уже написан.
Главная задача:
сохранить работающие части текущего проекта, особенно service discovery 18/18 и CLI boundary, но упростить и стабилизировать pipeline так, чтобы backend детерминированно владел иерархией, validation фильтровал отдельные ошибочные факты, связи искались отдельным ограниченным проходом, а каждый успешный аудит создавал immutable snapshot, доступный для выбора в UI.
LLM/CLI-agent не является источником истины архитектуры.
Основной принцип:
```
Agent proposes.
Backend verifies.
Backend owns the graph.
```
Agent отвечает только за задачи, где нужна семантическая интерпретация repository:
1. обнаружение сервисов;
2. обнаружение взаимодействий между уже известными сервисами;
3. указание evidence для найденных фактов.
Backend отвечает за:
- АС;
- ФП;
- принадлежность ФП к АС;
- принадлежность найденных сервисов к конкретной ФП текущего аудита;
- нормализацию;
- stable identity;
- дедупликацию;
- проверку evidence;
- проверку source/target;
- проверку допустимости связи;
- отбрасывание невалидных фактов;
- сборку итогового graph;
- создание hierarchy edges;
- публикацию snapshot;
- хранение истории аудитов;
- выбор версий.
Целевая модель MVP:
```
Автоматизированная система (АС)
└── Функциональная подсистема (ФП)
    ├── Service A
    ├── Service B
    ├── Service C
    └── ...
```
Между сервисами существуют связи:
```
Service A ──SYNC_CALL──────> Service B
Service C ──DEPENDS_ON─────> Service D
...
```
Для MVP НЕ требуется автоматически строить:
- модули;
- подмодули;
- сложную организационную декомпозицию;
- полный инфраструктурный topology graph;
- идеальную модель Kafka/Topic/Ingress/Database;
- graph diff;
- multi-agent consensus.
Если существующие enum/domain-типы MODULE, SUBMODULE, DATABASE, TOPIC, MESSAGE_BROKER и т.п. уже существуют — НЕ удалять их. Они могут понадобиться позже.
Но они не должны усложнять MVP и блокировать публикацию базового графа сервисов.
Ниже описан текущий фактический flow рабочей версии. Его необходимо использовать как источник контекста, но НЕ считать автоматически правильной целевой архитектурой.
Backend запускает локальный CLI-agent (GigaCode) через subprocess.
Существует инфраструктурный runner концептуально вида:
```
apps/api/app/infrastructure/agent_cli/runner.py
```
Пример логики:
```
AuditOrchestrator
    ↓
CliAgentRunner
    ↓
local `gigacode` executable
```
CLI запускается с repository root как cwd.
Prompt передаётся процессу через stdin.
stdout и stderr используются для диагностики.
CLI имеет timeout.
Ошибки запуска должны быть различимы:
- executable not found;
- timeout;
- non-zero exit code;
- missing output file;
- invalid output;
- invalid JSON contract.
Это решение необходимо сохранить.
Architecture payload не должен извлекаться из stdout.
Backend создаёт временную директорию:
```
TemporaryDirectory(prefix="architecture-audit-")
```
Внутри задаётся абсолютный output path, например:
```
/tmp/architecture-audit-abc123/architecture-result.json
```
Этот путь передаётся CLI-agent в prompt.
Agent обязан записать один JSON-файл.
Backend после завершения процесса:
1. проверяет существование файла;
2. проверяет, что файл не пуст;
3. ограничивает размер;
4. читает UTF-8;
5. парсит JSON;
6. проверяет top-level object;
7. валидирует Pydantic DTO;
8. только затем передаёт данные дальше.
Правило:
```
garbage stdout + valid result file = success
valid JSON stdout + missing/invalid result file = failure
```
stdout не должен быть fallback-источником архитектурных данных.
Концептуально результат CLI выглядит так:
```
{
  "nodes": [
    {
      "id": "local-node-id",
      "name": "service-name",
      "type": "MICROSERVICE",
      "repository_path": "relative/path",
      "metadata": {},
      "evidence": [
        {
          "path": "relative/file/path",
          "line_start": 1,
          "line_end": 5,
          "fragment": "exact source fragment"
        }
      ]
    }
  ],
  "edges": [
    {
      "id": "local-edge-id",
      "source": "local-node-id",
      "target": "local-node-id",
      "type": "SYNC_CALL",
      "metadata": {},
      "evidence": [
        {
          "path": "relative/file/path",
          "line_start": 1,
          "line_end": 5,
          "fragment": "exact source fragment"
        }
      ]
    }
  ],
  "warnings": []
}
```
Конкретные DTO/enum names необходимо брать из текущего codebase.
Не переписывать domain contracts только ради соответствия этому примеру.
На рабочей версии реализован концепт двух проходов CLI-agent внутри одного аудита.
Задача:
- найти компоненты;
- найти доступные связи;
- вернуть nodes + edges.
Реальный положительный результат:
на тестовой ФП удалось обнаружить 18 из 18 реальных сервисов.
Это самая ценная уже работающая способность.
Её необходимо сохранить.
Второй вызов получает список известных node IDs из первого прохода.
Его задача:
- НЕ искать новые сервисы;
- НЕ создавать новые nodes;
- найти дополнительные связи только между уже обнаруженными nodes.
Если Edge Recovery падает:
- аудит не должен падать;
- сервисы из первого прохода должны сохраниться;
- должен появиться warning;
- pipeline должен продолжиться.
Extraction failure может быть fatal.
Edge Recovery failure должен быть fail-soft.
На рабочей версии существует примерно такой pipeline:
```
CLI JSON
↓
mapper
↓
CandidateFact
↓
normalizer
↓
edge reference resolution
↓
deduplicator
↓
validation
↓
GraphAssembler
↓
GraphLevelValidator
↓
snapshot/publication
```
Внутри встречаются:
- mapper CLI JSON → CandidateFact;
- stable key normalization;
- resolution cli_local_id → stable_key;
- deduplication;
- EvidenceIntegrityValidator;
- DeterministicSemanticValidator;
- confidence/final-state logic;
- GraphAssembler;
- GraphLevelValidator.
Сам по себе такой набор компонентов допустим.
Проблема — текущая decision policy слишком сложная и способна уничтожить полезный результат.
Это критическая архитектурная проблема.
Validator не должен работать как единый глобальный gate:
```
есть хотя бы один проблемный факт
→ весь graph invalid
→ snapshot не создаётся
```
Это неправильная policy для данного MVP.
Нельзя просто полностью отключить validation.
Нужно изменить её ответственность.
Правильная модель:
```
candidate fact
↓
validate
├── valid   → оставить
├── warning → оставить или downgrade согласно локальному правилу
└── invalid → отбросить только этот факт
```
Аудит должен падать только при системной невозможности построить консистентный snapshot.
В текущем pipeline потенциально присутствуют одновременно:
- evidence decision;
- semantic decision;
- confidence decision;
- candidate final state;
- graph-level decision;
- publication decision.
Для MVP это избыточно.
Это создаёт ситуацию:
```
18 сервисов найдены
↓
после normalizer осталось 18
↓
после validator осталось 12
↓
после confidence осталось 5
↓
GraphLevelValidator заблокировал snapshot
↓
UI показывает 0
```
При этом понять причину сложно.
Целевой pipeline должен быть проще и наблюдаемее.
Agent не должен решать:
- к какой АС относится сервис;
- к какой ФП относится сервис;
- нужно ли строить CONTAINS edge ФП → сервис.
Backend уже знает контекст аудита.
Если аудит запущен для fp_id, а FP принадлежит as_id, то принадлежность детерминирована:
```
AS
└── FP
    └── все сервисы, найденные этим audit
```
Это должна быть системная инварианта.
На текущей рабочей версии обнаружение сервисов работает существенно лучше обнаружения relationships.
Поэтому service discovery и relationship discovery нельзя считать одной задачей.
Нужно разделить их.
Каждый успешный аудит должен давать отдельную immutable-версию архитектуры.
Пользователь должен иметь возможность:
- увидеть список предыдущих audit snapshots;
- выбрать нужную дату/версию;
- загрузить соответствующий graph;
- вернуться к latest.
Для MVP graph diff не нужен.
Целевой flow:
```
Frontend
    ↓
POST audit
    ↓
AuditService
    ↓
Audit queue / existing execution mechanism
    ↓
AuditOrchestrator
    ↓
Repository preflight / scan / RepositoryFileIndex
    ↓
PASS 1: SERVICE DISCOVERY
    ↓
raw service candidates
    ↓
normalize services
    ↓
deduplicate services
    ↓
validate service identity/evidence
    ↓
KNOWN SERVICE REGISTRY
    ↓
PASS 2: RELATIONSHIP DISCOVERY
    ↓
raw relationship candidates
    ↓
resolve source/target against known services
    ↓
validate edge structure
    ↓
validate edge evidence
    ↓
minimal semantic validation
    ↓
deduplicate edges
    ↓
VALID RELATIONS
    ↓
BACKEND-OWNED HIERARCHY
    ↓
GraphAssembler
    ↓
graph sanity check
    ↓
immutable Snapshot
    ↓
UI
```
Это обязательное архитектурное решение.
Главная задача первого прохода:
найти реальные deployable/application services внутри repository.
На тестовой ФП результат уже однажды составил 18/18.
Не ухудшать работающий discovery без доказанной необходимости.
Первый pass не обязан идеально находить все relationships.
Его главный output:
```
KnownServices
```
Пример:
```
[
  {
    "id": "orders-service",
    "name": "Orders Service",
    "repository_path": "services/orders",
    "evidence": [...]
  },
  {
    "id": "payments-service",
    "name": "Payments Service",
    "repository_path": "services/payments",
    "evidence": [...]
  }
]
```
После backend normalization local CLI ID не обязан оставаться canonical ID.
Backend должен сформировать stable identity.
После первого прохода backend должен иметь набор валидированных сервисов:
```
KnownServices = {
  stable_service_1,
  stable_service_2,
  ...
  stable_service_18
}
```
Для каждого сервиса должны быть доступны:
- stable id/key;
- display name;
- repository path;
- aliases/local CLI id при необходимости;
- evidence;
- metadata.
Это становится допустимым пространством source/target для Pass 2.
Второму проходу передаётся ограниченный список уже известных сервисов.
Задача:
найти только доказанные взаимодействия между этими сервисами.
Agent запрещено:
- создавать новые nodes;
- переименовывать сервисы;
- менять их IDs;
- ссылаться на неизвестные source/target;
- придумывать связь без evidence.
Prompt второго прохода должен быть уже и конкретнее первого.
Пример логики:
```
Known services:
- id=A, name=...
- id=B, name=...
- id=C, name=...

Find only relationships between these services.

Do not create nodes.
Use only provided IDs as source/target.
Every relation must contain exact repository evidence.
If relation cannot be proven, omit it.
```
Не пытаться сразу моделировать идеальную enterprise architecture.
Главная продуктовая задача:
показать пользователю реальные взаимодействия между обнаруженными сервисами.
Для MVP предпочтителен небольшой набор понятных relationship types.
Использовать существующие enum values codebase.
Если текущая модель содержит много типов, это нормально.
Но validation не должна требовать построения полной инфраструктурной промежуточной топологии, если цель — межсервисная связь.
Например, нельзя заставлять pipeline обязательно строить:
```
Service A
→ Kafka Producer
→ Topic
→ Kafka Consumer
→ Service B
```
только чтобы показать, что A и B взаимодействуют асинхронно.
Для первой версии допустимо сохранить доказанную service-to-service relation, если это совместимо с текущим domain contract.
Не добавлять новый enum без необходимости.
Любая найденная AI сущность должна иметь evidence.
Минимально:
- repository path;
- file path;
- source fragment;
- line range, если это поддерживается текущим index.
Обязательно:
- source;
- target;
- type;
- path;
- line_start;
- line_end;
- exact fragment.
Agent evidence не считается автоматически trusted.
Backend должен проверить его против repository snapshot/index.
Validator НЕ удаляется.
Validator НЕ должен быть одним глобальным блокирующим механизмом.
Validation делится на маленькие независимые проверки.
Проверять только понятные hard invariants:
- name существует;
- identity существует;
- type допустим;
- repository path/evidence корректны;
- сервис не является запрещённым hierarchy node;
- service не является очевидным duplicate уже известного сервиса.
Если сервис прошёл identity/evidence validation, он должен иметь высокий шанс попасть в snapshot.
Нельзя использовать сложный semantic validator, который превращает доказанные 18 сервисов в 5 без прозрачной причины.
Deterministic.
Проверить:
```
path exists?
line range valid?
fragment exists in the referenced source?
```
Если evidence невалидно:
```
reject candidate
+ warning/debug reason
```
Не падать всем audit.
Для каждого edge:
```
source ∈ KnownServices?
target ∈ KnownServices?
source != target?
```
Если нет:
```
drop edge
+ warning
```
Это НЕ ошибка всего graph.
Проверить:
- source;
- target;
- type;
- evidence;
- корректный enum;
- валидная структура DTO.
Невалидный edge отбрасывается.
Оставить только правила, которые имеют очевидный и детерминированный смысл.
Не использовать semantic validation как систему догадок.
Если текущий validator проверяет строго инфраструктурные правила, которые не нужны MVP service graph, оценить:
1. можно ли применять их только к соответствующим entity types;
2. можно ли не использовать сложную rule для service-to-service edge;
3. можно ли перевести отдельные неоднозначные случаи в warning.
Не делать глобальное validator = disabled.
Нужно сделать validation локальной и объяснимой.
Сложную ConfidencePolicy убрать из критического пути CLI MVP, если именно она блокирует полезные факты.
Не обязательно удалять существующие классы.
Можно оставить их для legacy/future path.
Но CLI pipeline должен стремиться к простой policy:
```
VALID
INVALID
VALID_WITH_WARNING
```
или использовать уже существующие состояния, сопоставленные с такой семантикой.
Не вводить новый state enum без необходимости.
Это обязательная граница.
Аудит может стать FAILED, если:
- repository недоступен;
- scanner/preflight не может работать;
- CLI executable не запускается на обязательном первом pass;
- первый pass не создаёт валидный result artifact;
- result contract полностью невалиден;
- невозможно получить ни одного валидного service;
- невозможно создать консистентный snapshot из-за системной ошибки persistence;
- graph содержит системно битые ID после backend assembly.
Аудит НЕ должен падать, если:
- один service candidate невалиден;
- один edge невалиден;
- Edge Recovery timeout;
- Edge Recovery вернул битый отдельный edge;
- relation не прошла evidence check;
- часть relationships не найдена;
- graph содержит сервисы, но 0 валидных отношений.
Пример:
```
18 valid services
0 valid relations
```
Это:
```
COMPLETED_WITH_WARNINGS
```
и snapshot должен быть создан.
Это MUST.
Hierarchy не должна зависеть от CLI output.
Backend уже знает:
```
AS
↓
FP
↓
audit
```
Поэтому при graph assembly backend должен детерминированно создать:
```
AS --CONTAINS--> FP
FP --CONTAINS--> Service 1
FP --CONTAINS--> Service 2
...
FP --CONTAINS--> Service N
```
Каждый сервис, найденный и опубликованный в рамках audit конкретной ФП, автоматически принадлежит этой ФП.
Если одна ФП принадлежит одной АС:
```
FP.as_id
```
этого достаточно для построения hierarchy.
Agent не должен генерировать:
- AUTOMATED_SYSTEM;
- FUNCTIONAL_SUBSYSTEM;
- MODULE;
- SUBMODULE.
Не использовать LLM для того, что backend уже знает из данных приложения.
GraphAssembler должен быть максимально тупым и предсказуемым.
На вход:
```
AS
FP
validated services
validated relations
```
На выход:
```
GraphSnapshot payload
```
Assembler должен:
1. создать AS node;
2. создать FP node;
3. добавить AS → CONTAINS → FP;
4. добавить service nodes;
5. добавить FP → CONTAINS → Service;
6. добавить только validated service relationships;
7. не выполнять AI-specific validation;
8. не угадывать local CLI IDs;
9. не заниматься сложной confidence policy.
Все reference resolution должно произойти раньше.
GraphLevelValidator оставить как последний safety net, а не основной quality gate.
Он проверяет системную целостность финального graph.
Hard invariants:
- unique node IDs;
- unique edge IDs;
- every edge source exists;
- every edge target exists;
- AS существует;
- FP существует;
- FP связан с AS;
- каждый published service связан с текущей FP;
- graph DTO валиден.
Он НЕ должен решать:
- насколько LLM уверена;
- достаточно ли красивый edge;
- доказана ли конкретная строка evidence;
- хорош ли semantic interpretation одного candidate.
Это должно быть проверено раньше.
Невалидный AI edge не должен доходить до GraphLevelValidator.
Каждый успешный audit создаёт отдельный immutable snapshot.
Минимально snapshot должен иметь:
```
id
audit_id
fp_id
created_at
graph payload / persisted graph representation
node_count
edge_count
```
Если текущая DB schema уже реализует snapshot иначе — не переписывать её без необходимости.
Главные продуктовые invariants:
```
Audit #1 → Snapshot #1
Audit #2 → Snapshot #2
Audit #3 → Snapshot #3
```
Старый snapshot не изменяется новым аудитом.
Snapshot создаётся даже если:
```
services > 0
edges = 0
```
В таком случае audit имеет warnings.
Нужно проверить текущие routes/repositories.
Целевой функционал:
```
GET snapshots for FP
GET graph by snapshot
```
Не обязательно использовать именно такие URL, если существующие API contracts уже отличаются.
Frontend должен иметь возможность запросить:
- latest snapshot;
- список snapshots текущей ФП;
- конкретный snapshot graph.
Не менять API без необходимости.
Для текущей ФП пользователь должен увидеть выбор версии, например:
```
Версия:
[ Последняя — 25.08.2026 23:41 ▼ ]

25.08.2026 23:41
25.08.2026 21:15
24.08.2026 16:08
```
При выборе старой версии:
- frontend запрашивает graph выбранного snapshot;
- canvas отображает именно его;
- новый audit не удаляет старую версию;
- можно вернуться к latest.
Graph diff не нужен.
Редактирование старого snapshot не нужно.
Нужна прозрачность pipeline.
Audit должен по возможности сохранять/возвращать counters:
```
raw_service_count
normalized_service_count
validated_service_count
published_service_count

raw_edge_count
validated_edge_count
published_edge_count
rejected_edge_count
```
Если существующая schema позволяет добавить это в JSON summary без migration — использовать этот путь.
Не делать сложную DB migration только ради counters, если это рискованно.
Минимально counters должны быть доступны в logs/debug summary.
Пример:
```
Service discovery:
raw: 18
normalized: 18
validated: 18
published: 18

Relationship discovery:
raw: 17
validated: 12
rejected: 5
published: 12
```
Это позволяет понять, где теряются данные.
Каждый rejected candidate должен иметь понятную machine-readable или human-readable причину.
Например:
```
INVALID_EVIDENCE
UNKNOWN_SOURCE_SERVICE
UNKNOWN_TARGET_SERVICE
INVALID_EDGE_TYPE
DUPLICATE_SERVICE
DUPLICATE_EDGE
EDGE_RECOVERY_FAILED
RELATIONSHIP_NOT_PROVEN
```
Не обязательно создавать новый enum, если текущая warning infrastructure проще.
Главная задача — не писать безликое:
```
validation failed
```
Нужно понимать, почему.
У нас есть тестовая функциональная подсистема, для которой известен реальный состав:
```
Expected services = 18
```
Это необходимо превратить в golden acceptance scenario.
Минимум:
```
expected services: 18
found correct services: 18
duplicates: 0
unknown fake services: 0
```
Желательно выполнить несколько последовательных запусков.
Цель демонстрационного качества:
```
3 последовательных аудита
→ те же 18 сервисов
```
Если модель нестабильна, необходимо как минимум зафиксировать проблему и не ухудшать successful discovery prompt/pipeline.
Нельзя требовать «найти все связи в мире», если нет ground truth.
Нужно вручную определить небольшой golden set доказанных отношений.
Например:
```
Golden relations = 10
```
Далее измерять:
```
True Positive
False Positive
False Negative
```
Приоритет MVP:
```
precision > recall
```
Лучше:
```
18 сервисов
8 доказанных связей
0 ложных
```
чем:
```
18 сервисов
30 связей
15 ложных
```
Любая displayed relation должна быть доказуема repository evidence.
Обязательные тесты:
- valid service survives;
- duplicate service не создаёт второй published node;
- invalid evidence service rejected;
- один rejected service не уничтожает остальные.
- known source + known target + valid evidence → survives;
- unknown source → rejected;
- unknown target → rejected;
- invalid evidence → rejected;
- duplicate edge → deduplicated/rejected;
- invalid edge не блокирует valid services;
- invalid edge не блокирует другие valid edges.
Критический regression test:
```
18 valid services
+
1 invalid edge
=
snapshot with 18 services
+
invalid edge absent
+
warning present
```
Критические сценарии:
```
18 services
8 edges
→ Snapshot A
```
```
18 services
10 edges
→ Snapshot B
```
После этого:
```
Snapshot A still exists
Snapshot B exists
latest = Snapshot B
```
Выбор Snapshot A в UI показывает старый graph.
Выбор Snapshot B показывает новый graph.
Известная проблема:
один и тот же repository может между запусками давать разное количество сервисов.
Не решать сейчас через:
- 5 параллельных агентов;
- majority vote;
- embeddings;
- vector database;
- сложный consensus;
- distributed workers.
Сначала проверить более дешёвые способы:
1. фиксированный prompt;
2. одинаковый repository context;
3. deterministic file ordering;
4. ограниченный scope;
5. explicit output contract;
6. отдельный service discovery pass;
7. отдельный relationship pass;
8. отсутствие лишней ответственности в одном prompt.
Если service discovery уже даёт 18/18 — не менять его без необходимости.
Приоритетно сохранить:
- FastAPI;
- React/Vite frontend;
- текущий AuditService;
- существующий audit execution mechanism / queue;
- CliAgentRunner;
- file-based JSON result;
- strict external CLI DTO;
- CandidateFact, если он уже является общей domain boundary;
- RepositoryFileIndex;
- normalizer;
- stable key logic;
- deduplicator;
- evidence validation primitives;
- GraphAssembler как компонент;
- Graph snapshot persistence;
- существующие API contracts;
- существующие DB migrations;
- frontend canvas.
В CLI MVP необходимо оценить упрощение:
- ConfidencePolicy;
- synthetic LLM validation;
- сложных final candidate states;
- чрезмерной semantic validation;
- глобальных publication gates.
Не обязательно удалять legacy implementation.
Можно сделать отдельную простую CLI policy поверх существующих primitives.
Главное:
```
AI candidate quality decision
```
не должен быть размазан по 6 независимым слоям.
Не делать rewrite проекта с нуля.
Не делать:
- новый backend framework;
- новый frontend;
- новую database;
- Redis;
- Celery;
- Kafka для internal queue;
- Kubernetes;
- vector DB;
- embeddings;
- module/submodule inference;
- graph diff;
- сложный agent framework;
- универсальный enterprise metamodel;
- массовый refactoring;
- переименование половины директорий;
- новый repository layout.
Время и цель проекта этого не требуют.
После упрощения код должен концептуально читаться примерно так:
```
async def run_audit(audit):
    repo_context = prepare_repository(audit)

    raw_services = await discover_services(repo_context)

    services = normalize_services(raw_services)
    services = deduplicate_services(services)
    services, service_warnings = validate_services(
        services,
        repo_context=repo_context,
    )

    if not services:
        fail_audit("No valid services discovered")

    raw_relations = []
    relation_warnings = []

    try:
        raw_relations = await discover_relationships(
            repo_context=repo_context,
            known_services=services,
        )
    except Exception as exc:
        relation_warnings.append(
            f"RELATIONSHIP_DISCOVERY_FAILED: {exc}"
        )

    relations = resolve_relation_references(
        raw_relations,
        known_services=services,
    )

    relations = deduplicate_relations(relations)

    relations, validation_warnings = validate_relations(
        relations,
        known_services=services,
        repo_context=repo_context,
    )

    graph = build_graph(
        automated_system=audit.functional_subsystem.automated_system,
        functional_subsystem=audit.functional_subsystem,
        services=services,
        relations=relations,
    )

    validate_graph_integrity(graph)

    snapshot = persist_snapshot(
        audit=audit,
        graph=graph,
    )

    complete_audit(
        snapshot=snapshot,
        warnings=(
            service_warnings
            + relation_warnings
            + validation_warnings
        ),
    )
```
Не копировать этот код буквально.
Он показывает распределение ответственности.
Использовать существующие реальные классы и naming проекта.
Отвечает только за:
- process invocation;
- timeout;
- cwd;
- stdin;
- output path;
- stdout/stderr diagnostics;
- result DTO validation.
Не отвечает за domain validation.
Отвечает за:
```
external CLI DTO → internal domain candidate
```
Не отвечает за snapshot.
Отвечает за stable identity.
Отвечают за отдельный candidate/fact.
Не собирают graph.
Получает уже проверенные факты.
Проверяет только консистентность собранного graph.
Сохраняет immutable graph version.
Не начинать с массовой реализации.
Сначала изучить текущий project.
Найти реальные:
- audit routes;
- AuditService;
- AuditOrchestrator;
- CLI runner;
- prompt builders;
- CLI contracts;
- CandidateFact;
- mapper;
- normalizer;
- deduplicator;
- Evidence validator;
- Semantic validator;
- ConfidencePolicy;
- GraphAssembler;
- GraphLevelValidator;
- snapshot models/repositories/services;
- snapshot API;
- frontend version selector.
Составить фактический flow по текущему коду.
Для каждого target requirement указать:
```
ALREADY WORKS
PARTIALLY WORKS
BROKEN
MISSING
```
Особенно:
```
service discovery
relationship discovery
backend hierarchy
candidate validation
graph publication
snapshot creation
snapshot history
version selector
```
До кодирования показать список файлов, которые необходимо изменить.
Для каждого:
- path;
- зачем;
- ожидаемый diff;
- риск;
- зависит ли от других изменений.
Не менять unrelated files.
Приоритет:
1. сохранить working service discovery;
2. сделать backend-owned hierarchy;
3. разделить service discovery и relationship discovery;
4. сделать relationship pass bounded известными сервисами;
5. вернуть deterministic validation в виде candidate filtering;
6. убрать invalid edge из graph до GraphLevelValidator;
7. сделать snapshot creation устойчивым при 0 edges;
8. обеспечить snapshot history;
9. обеспечить выбор snapshot в UI;
10. добавить diagnostics/counters;
11. покрыть critical regression tests.
- typed CLI errors;
- explicit warning reasons;
- deterministic context ordering;
- Edge Recovery fail-soft;
- fake CLI test fixture;
- несколько golden integration tests.
- дополнительные entity types;
- Kafka/DB topology;
- diff snapshots;
- confidence scoring;
- multi-agent stability improvements;
- module/submodule.
Реальный GigaCode CLI не использовать в unit tests.
Нужен fake/mock boundary.
Проверить:
- success + valid file;
- garbage stdout + valid file;
- missing file;
- empty file;
- invalid JSON;
- invalid DTO;
- timeout;
- executable missing;
- non-zero exit.
- 18 input services → 18 valid published services;
- duplicate → one;
- bad evidence → candidate dropped;
- remaining services survive.
- known pair + evidence → published edge;
- unknown source → dropped;
- unknown target → dropped;
- invalid evidence → dropped;
- second pass failure → snapshot still created.
- AS exists;
- FP exists;
- AS→FP exists;
- every service has FP→service;
- every edge references existing node;
- no duplicate node IDs;
- invalid relation never reaches final graph.
- immutable history;
- latest works;
- old snapshot remains readable;
- 18 services + 0 edges still creates snapshot.
В audit logs/summary должно быть легко увидеть:
```
AUDIT
repository=...
fp_id=...
as_id=...

SERVICE_DISCOVERY
raw=18
normalized=18
validated=18
published=18

RELATIONSHIP_DISCOVERY
raw=15
validated=10
rejected=5
published=10

SNAPSHOT
id=...
nodes=20
relations=10
warnings=5
```
Если graph пустой, debug order:
```
1. raw service count
2. normalized service count
3. validated service count
4. published service count
5. raw edge count
6. validated edge count
7. snapshot id
8. graph API
9. frontend
```
Не начинать диагностику пустого graph с frontend.
Проект готов к демонстрации, если выполняется сценарий:
1. Пользователь выбирает/создаёт АС.
2. Пользователь выбирает/создаёт ФП с repository.
3. Нажимает Провести аудит.
4. Backend запускает CLI service discovery.
5. На тестовой ФП находятся 18/18 сервисов.
6. Backend понимает иерархию:
```
АС
└── ФП
    ├── 18 сервисов
```
7. Второй pass получает только эти 18 сервисов.
8. Agent ищет связи между ними.
9. Backend отбрасывает недоказанные/невалидные edges.
10. Валидные edges отображаются.
11. Отсутствие edges не уничтожает найденные сервисы.
12. Создаётся immutable snapshot.
13. Повторный audit создаёт новый snapshot.
14. Старый snapshot остаётся доступен.
15. В UI можно переключить версию.
16. Invalid candidate не способен блокировать весь полезный graph.
17. Audit diagnostics показывают, где были отброшены данные.
Самый важный regression test продукта:
```
Given:
- current AS exists
- current FP exists
- service discovery returns 18 valid services
- relationship discovery returns:
    - 8 valid edges
    - 3 invalid edges

When:
- audit pipeline completes

Then:
- snapshot is created
- snapshot belongs to current FP
- hierarchy contains:
    AS → FP
    FP → all 18 services
- all 18 services are present
- 8 valid relations are present
- 3 invalid relations are absent
- warnings contain rejection reasons
- audit status is COMPLETED or COMPLETED_WITH_WARNINGS
- previous snapshots remain unchanged
```
Если этот test проходит — core MVP architecture считается рабочей.
Не пытаться построить идеальную универсальную архитектурную платформу.
Не пытаться спасти каждый существующий abstraction.
Не пытаться переписать проект.
Правильная стратегия:
```
preserve working infrastructure
+
preserve 18/18 discovery
+
simplify validation policy
+
backend-owned hierarchy
+
bounded relationship discovery
+
immutable snapshots
+
good diagnostics
=
demo-ready MVP
```
При выборе между:
```
большой красивый refactoring
```
и:
```
локальное понятное изменение существующего pipeline
```
выбирать второе.
При выборе между:
```
показать много сомнительных связей
```
и:
```
показать меньше, но доказанных
```
выбирать второе.
При выборе между:
```
сломать snapshot из-за одного плохого edge
```
и:
```
отбросить edge + warning + сохранить полезный graph
```
всегда выбирать второе.
Перед внесением изменений агент обязан вернуть:
Фактический audit flow из текущего codebase.
Что можно оставить без изменений.
Что сейчас блокирует MVP.
Как существующие классы будут использоваться в целевой архитектуре.
Таблица:
```
path | action | reason | risk
```
Где action:
```
KEEP
MODIFY
ADD
REMOVE_FROM_CRITICAL_PATH
```
Удалять файл физически только если это действительно необходимо.
Небольшие независимые этапы.
Только после этого переходить к коду.
После реализации предоставить:
1. фактический audit flow до изменений;
2. фактический audit flow после изменений;
3. список изменённых файлов;
4. почему изменён каждый файл;
5. какие старые components сохранены;
6. какие components убраны только из critical path;
7. service discovery result;
8. relationship discovery result;
9. validation counters;
10. snapshot behavior;
11. version history behavior;
12. frontend selector behavior;
13. результаты tests;
14. оставшиеся known limitations;
15. что НЕ реализовано намеренно;
16. дальнейшие шаги после MVP.
Не отвечать просто готово.
Текущий проект не нужно переписывать с нуля.
Его внешний каркас пригоден:
```
FastAPI
React
AuditService
AuditOrchestrator
CLI subprocess
CandidateFact
Normalizer
Deduplicator
GraphAssembler
Snapshot persistence
```
Главная проблема находится в середине pipeline:
```
AI output
→ excessive validation/decision complexity
→ graph publication
```
Нужно заменить модель:
```
validator decides whether the whole graph deserves to exist
```
на:
```
validators independently filter candidate facts
GraphLevelValidator only protects final structural integrity
```
И убрать из AI ответственность за hierarchy.
Целевая ответственность:
```
AI:
repository semantics

Backend:
truth, ownership, hierarchy, validation, versions

Frontend:
visualization and version navigation
```
Это и является целевой архитектурой MVP.