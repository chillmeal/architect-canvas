---
name: component-analysis
description: Extract evidence-backed architecture component candidate facts from bounded repository context. Do not infer AS, FP, module, or submodule hierarchy.
priority: 80
---

# Skill: component-analysis

## 1. Назначение

Определить реальные архитектурные компоненты внутри одной ФП.

Работать по одному `AnalysisUnit`.

Основной результат — `CandidateFact` типа `NODE`.

---

## 2. Основной принцип

Компонент должен представлять архитектурно значимую runtime/deployable сущность либо значимый инфраструктурный объект.

Не превращать каждый package/class/module source code в node.

---

## 3. Допустимые inferred types v1

Можно предлагать:

```text
MICROSERVICE
APPLICATION_COMPONENT
INFRA_COMPONENT
MESSAGE_BROKER
TOPIC
DATABASE
EXTERNAL_SYSTEM
API_ENDPOINT
UNKNOWN
```

Запрещено inferred:

```text
AUTOMATED_SYSTEM
FUNCTIONAL_SUBSYSTEM
MODULE
SUBMODULE
```

---

## 4. Вход

Для одного unit:

```text
unit metadata
selected context fragments
discovery hints
repository metadata
schema version
```

Контекст должен быть bounded.

Если часть файлов omitted — не делать вид, что они были прочитаны.

---

## 5. Что нужно определить

Для каждого component candidate:

```text
fact_id
fact_kind = NODE
candidate_schema_version
node_type
name
evidence[]
metadata
```

В metadata по возможности:

```text
stable_key
repository_path
artifact_id
deployment_name
application_name
package_name
aliases
technology
```

---

## 6. Stable identity

Особое внимание уделять идентификаторам, которые переживут повторный Audit.

Сильные сигналы:

```text
deployment name
artifact id
application name
explicit service name
runtime package metadata
```

Directory path может использоваться как часть identity, но не всегда должен быть единственным источником.

Пример metadata:

```json
{
  "stable_key": "service/profile",
  "repository_path": "services/profile",
  "artifact_id": "profile-service",
  "aliases": ["profile-api"]
}
```

---

## 7. Evidence

Каждый CandidateFact обязан иметь минимум одно evidence.

Предпочтительно несколько независимых сигналов.

Evidence должно ссылаться на:

```text
relative_path
file_hash
line_start
line_end
fragment marker/hash
source_type
strength
analysis_unit_id
```

---

## 8. Strength guidance

### STRONG

Примеры:

- deployment manifest явно создаёт workload;
- executable application manifest;
- Spring Boot main + artifact/deployment identity;
- явная DB/broker resource declaration.

### MEDIUM

Примеры:

- application name config;
- datasource config;
- explicit service URL;
- topic config.

### WEAK

Примеры:

- README;
- naming similarity;
- комментарии;
- directory names.

WEAK alone не должен приводить к уверенной классификации.

---

## 9. SERVICE / MICROSERVICE

Не считать любую библиотеку сервисом.

Признаки deployable service:

- имеет runtime entry point;
- отдельный deployment/container;
- отдельный build artifact;
- отдельную application identity;
- конфигурацию запуска.

Если признаки конфликтуют — `APPLICATION_COMPONENT` или `UNKNOWN` + unresolved question предпочтительнее догадки.

---

## 10. DATABASE

Создавать DATABASE candidate только если есть подтверждённая архитектурная зависимость/ресурс.

Не создавать node только из названия класса repository.

---

## 11. MESSAGE_BROKER / TOPIC

TOPIC может быть отдельной node, если это полезно для графа async interaction.

Если приложение решит представлять topic только metadata edge — следовать текущей schema/policy.

Не дублировать один topic под разными aliases без evidence.

---

## 12. EXTERNAL_SYSTEM

Если найден endpoint к сервису вне текущего repository и target нельзя сопоставить с известным внутренним component:

можно предложить `EXTERNAL_SYSTEM`.

Не создавать внутренний MICROSERVICE на основании похожего имени.

---

## 13. API_ENDPOINT

Создавать отдельные API_ENDPOINT nodes только если текущая graph policy это действительно использует.

Не взрывать граф сотнями endpoint nodes, если бизнес-ценность — service-to-service architecture.

---

## 14. Unknown policy

Если недостаточно данных:

```text
UNKNOWN
```

или unresolved question.

Не выбирать тип ради заполнения поля.

---

## 15. Output

Для каждого unit сохранять отдельный artifact:

```text
components/<unit-id>.json
```

Пример:

```json
{
  "schema_version": "1.0",
  "unit_id": "service-profile",
  "candidates": [],
  "unresolved_questions": [],
  "warnings": []
}
```

---

## 16. Запрещено

Не:

- назначать final confidence;
- создавать final GraphNode;
- исправлять другие unit artifacts;
- создавать AS/FP/Module/Submodule;
- выполнять source code;
- считать README единственным доказательством runtime architecture.

---

## 17. Критерий качества

Каждый NODE candidate должен отвечать на два вопроса:

1. Почему эта сущность архитектурно значима?
2. Какими точными source evidence это подтверждается?

Если на один из вопросов нет ответа — кандидат должен быть unknown/review, а не уверенным фактом.
