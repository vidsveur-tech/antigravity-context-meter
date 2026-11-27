---
name: context
description: Показывает сколько токенов контекстного окна занято в текущем чате, остаток 5-часового и недельного лимитов (Weekly / Five Hour Limit Remaining) и даёт кнопку открытия живого виджета Context Meter в боковой панели. Используй при вызове /context или вопросах о текущем расходе токенов/контекста/квоты.
---

# Context & Quota Usage (`/context`)

Когда пользователь вызывает `/context` или спрашивает, сколько контекста или квоты осталось:

1. В одной команде посчитай через `node ~/.gemini/config/plugins/context-meter/sidecars/meter/main.mjs --self-test <conversation-id>` и текущие метрики контекста из `transcript.jsonl`, и актуальные остатки квот (`Five Hour Limit Remaining` и `Weekly Limit Remaining`).
2. Ответь максимально кратко (3–4 строки):
   - Сколько токенов занято сейчас из лимита окна (`1M` для Gemini), сколько из кэша.
   - Остаток 5-часового (`Five Hour Limit Remaining`) и недельного (`Weekly Limit Remaining`) лимитов и время до сброса.
3. Добавь кликабельную пилюлю для открытия живого реал-тайм виджета в боковой панели:
   `[Context](sidecar://context-meter/meter/)`
