# Antigravity Context Meter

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
