---
name: relationship-analysis
description: Extract evidence-backed relationships only between components from the supplied global component index and bounded repository context.
priority: 80
---

# Skill: relationship-analysis

## 1. Назначение

Определить подтверждённые архитектурные взаимодействия между уже найденными компонентами.

Основной результат — `CandidateFact` типа `EDGE`.

---

## 2. Предусловие

Skill запускается только после component analysis.

На вход должен быть доступен global component index:

```text
stable_key
name
aliases
artifact_id
deployment_name
repository_path
node_type
```

Это снижает риск hallucinated targets.

---

## 3. Поддерживаемые edge types

Основной scope v1:

```text
SYNC_CALL
ASYNC_PUBLISH
ASYNC_SUBSCRIBE
DATA_READ
DATA_WRITE
ROUTES_TO
DEPENDS_ON
UNKNOWN
```

`CONTAINS` между AS/FP и сервисами не должен выводиться агентом из исходников.

---

## 4. Источники HTTP/REST связей

Искать:

- declarative HTTP clients;
- configured base URLs;
- service discovery names;
- explicit client construction;
- route/gateway config;
- environment variables;
- deployment/service names.

Не считать любой URL архитектурной связью.

---

## 5. gRPC/RPC

Искать:

- generated client usage;
- channel target;
- service config;
- protobuf service dependency;
- runtime endpoint config.

Само наличие `.proto` не всегда доказывает runtime call.

---

## 6. Kafka / async

Искать:

- producer declarations;
- consumer/listener declarations;
- topic names;
- bindings;
- event publishers;
- subscription config.

Предпочтительный graph pattern, если TOPIC является node:

```text
Producer
→ ASYNC_PUBLISH
→ Topic

Consumer
→ ASYNC_SUBSCRIBE
→ Topic
```

Следовать текущему контракту приложения по направлению edge.

---

## 7. Database relations

Искать:

- datasource config;
- DB URL/host;
- ORM/runtime config;
- explicit database/schema name;
- migrations ownership.

Не считать использование ORM repository class доказательством отдельной DB node без runtime/config evidence.

---

## 8. External systems

Если target не сопоставим с внутренним component index:

- проверить endpoint/host/system identity;
- при достаточном evidence использовать существующий/новый EXTERNAL_SYSTEM candidate;
- при недостатке данных оставить unresolved.

Не создавать фальшивый internal service.

---

## 9. Target resolution

Порядок сопоставления:

```text
exact stable_key
→ explicit artifact/deployment name
→ exact alias
→ strong config identity
→ unresolved
```

Naming similarity alone недостаточна.

---

## 10. CandidateFact EDGE

Минимум:

```text
fact_id
fact_kind = EDGE
candidate_schema_version
edge_type
source_stable_key
target_stable_key
evidence[]
metadata
```

Metadata по возможности:

```text
protocol
contract
endpoint
topic
resource
direction
```

---

## 11. Direction

Не угадывать direction.

Например:

```text
service-a config contains SERVICE_B_URL
```

может быть сильным признаком outbound call, если есть client usage.

Но один config key без usage может быть только MEDIUM/WEAK evidence.

---

## 12. Evidence

Каждая edge обязана иметь evidence.

Желательно подтверждение из source + config/deployment.

Пример:

```text
Feign client declaration
+
service name configuration
```

сильнее, чем только одна строка README.

---

## 13. Duplicate handling

Skill может заметить alias duplicates, но финальная deduplication остаётся в backend.

Не изменять stable keys других component artifacts самостоятельно.

---

## 14. Missing target

Если есть доказанный вызов:

```text
profile-service → auth.internal
```

но target не известен:

не создавать `auth-service` как MICROSERVICE автоматически.

Предпочтительно:

```text
EXTERNAL_SYSTEM candidate
```

при достаточной identity либо:

```text
REVIEW_REQUIRED / unresolved
```

---

## 15. Output

Сохранять:

```text
relationships/relationships.jsonl
```

Одна строка — один edge candidate либо один structured unresolved item.

---

## 16. Запрещено

Не:

- создавать финальный GraphEdge;
- назначать final confidence;
- использовать только naming similarity;
- создавать Module/Submodule;
- выполнять код;
- считать undocumented guessed call подтверждённым.

---

## 17. Критерий качества

Для каждой связи должны быть понятны:

```text
кто вызывает
кого/что
каким способом
в каком направлении
на основании какого source evidence
```

Если один из ключевых элементов не определяется — связь должна быть marked unresolved/review, а не достроена догадкой.
