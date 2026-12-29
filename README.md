# Antigravity Context Meter

[English](#english) | [Русский](#русский)

<a id="english"></a>

A local UI plugin for **Google Antigravity** that shows in real time:
- current chat context window usage (system + conversation);
- **Five Hour Limit Remaining** and **Weekly Limit Remaining** quotas with a reset countdown;
- cache hit rate (`cache_read_tokens`), active model, steps, and tools;
- a step-by-step context growth chart and the **top 4 heaviest jumps**.

## Installation on a new Mac (or another computer)

No external dependencies (`npm install`) required — the plugin uses the built-in Antigravity `sidecar_sdk` and Node.js.

```bash
git clone https://github.com/vidsveur-tech/antigravity-context-meter.git ~/.gemini/config/plugins/context-meter
```

After cloning, Antigravity picks up the plugin automatically without a restart. Open the **Context** tab via **`+`** in the right sidebar of any chat (or run `/context`).

## Update

```bash
cd ~/.gemini/config/plugins/context-meter && git pull
```

---

<a id="русский"></a>

Локальный UI-плагин для **Google Antigravity**, который в реальном времени показывает:
- заполненность контекстного окна текущего чата (система + диалог);
- остаток квот **Five Hour Limit Remaining** и **Weekly Limit Remaining** с таймером до сброса;
- процент попадания в кэш (`cache_read_tokens`), активную модель, шаги и инструменты;
- пошаговый график роста контекста и **топ-4 самых тяжёлых скачка**.

## Установка на новый Mac (или другой компьютер)

Внешних зависимостей (`npm install`) нет — плагин использует встроенный в Antigravity `sidecar_sdk` и Node.js.

```bash
git clone https://github.com/vidsveur-tech/antigravity-context-meter.git ~/.gemini/config/plugins/context-meter
```

После клонирования Antigravity подхватит плагин автоматически без перезапуска. Откройте вкладку **Context** через **`+`** в правой боковой панели любого чата (или вызовите `/context`).

## Обновление

```bash
cd ~/.gemini/config/plugins/context-meter && git pull
```
