---
name: architecture-validation
description: Independently validate architecture candidate facts against evidence and return structured validation decisions without publishing the final graph.
priority: 90
---

# Skill: architecture-validation

## 1. Назначение

Независимо проверить semantic validity архитектурных CandidateFacts.

Skill не ищет архитектуру заново.

Он отвечает на вопрос:

> Поддерживает ли указанное evidence конкретный архитектурный вывод?

---

## 2. Вход

Для каждого candidate:

```text
CandidateFact
evidence
minimal independent context
known component identities
schema metadata
```

Не передавать reasoning предыдущего analyzer как доказательство.

---

## 3. Решения

Допустимые semantic decisions:

```text
SUPPORTED
CONTRADICTED
INSUFFICIENT_EVIDENCE
AMBIGUOUS
INVALID_SEMANTICS
```

---

## 4. SUPPORTED

Использовать, только если evidence действительно подтверждает claim.

Не означает автоматическую публикацию.

Backend всё равно выполняет:

- evidence integrity validation;
- deterministic semantic validation;
- confidence policy;
- graph invariants.

---

## 5. CONTRADICTED

Использовать, если source явно противоречит candidate.

Пример:

candidate:

```text
A → B HTTP
```

но cited code показывает client к C.

---

## 6. INSUFFICIENT_EVIDENCE

Evidence релевантно, но его недостаточно для заявленной уверенности/семантики.

Пример:

```text
AUTH_SERVICE_URL
```

без фактического client usage.

---

## 7. AMBIGUOUS

Есть несколько правдоподобных интерпретаций.

Пример:

одно имя deployment используется несколькими logical components и target нельзя определить однозначно.

---

## 8. INVALID_SEMANTICS

Candidate нарушает смысловые правила.

Примеры:

- DATABASE используется как producer;
- edge direction несовместимо с evidence;
- node classified как MICROSERVICE, но evidence доказывает library;
- target identity не существует и выдумана.

---

## 9. Evidence checks

Semantic validator должен проверить:

```text
evidence относится к candidate
cited fragment соответствует claim
direction подтверждается
target/source identity подтверждаются
protocol/type не придуманы
```

Он не обязан проверять file hash cryptographically — это делает backend.

---

## 10. Независимость

Validator не должен принимать candidate только потому, что analyzer был уверен.

Не использовать:

```text
analyzer_confidence
previous reasoning
"the previous agent concluded..."
```

как evidence.

---

## 11. Unknown > forced decision

Если evidence недостаточно:

```text
INSUFFICIENT_EVIDENCE
```

лучше, чем SUPPORTED.

Если смысл неоднозначен:

```text
AMBIGUOUS
```

лучше, чем случайный выбор.

---

## 12. Output

Сохранять в:

```text
validation/decisions.jsonl
```

Пример:

```json
{
  "schema_version": "1.0",
  "fact_id": "edge-123",
  "decision": "SUPPORTED",
  "reason_codes": [],
  "message": "HTTP client declaration and configured target support the edge"
}
```

---

## 13. Repair

Validator не должен молча переписывать CandidateFact.

Если candidate неверен:

```text
decision
+
reason
```

Отдельный controlled repair pass может быть выполнен orchestrator-ом, если это предусмотрено workflow.

Максимум один repair pass в MVP.

---

## 14. Запрещено

Не:

- назначать final confidence;
- публиковать candidate;
- менять DB;
- менять source repo;
- придумывать новое evidence;
- расширять line ranges ради подтверждения;
- использовать вывод analyzer как единственный аргумент.

---

## 15. Критерий качества

Validation должна быть консервативной.

Главный принцип:

> false negative предпочтительнее false positive, если доказательств недостаточно.

Для архитектурного аудита ложная подтверждённая связь опаснее, чем корректно отмеченная неопределённость.
