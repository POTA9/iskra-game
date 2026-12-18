# ИСКРА — Неон-Рогалик (Соло, PvP FFA, Кооп + PostgreSQL/WebSocket Бэкенд)

## Подключение базы данных (чтобы аккаунты НЕ сбрасывались)

В `server.js` встроена поддержка **PostgreSQL** через переменную окружения `DATABASE_URL` (таблица `users` создаётся автоматически при старте!). Если `DATABASE_URL` не задана, сервер использует локальный файл `data/users.json`.

### Бесплатная база на Neon или Supabase (рекомендуется)
1. Зарегистрируйся на **Neon.tech** (или **Supabase.com** / **Render Postgres**).
2. Создай бесплатный проект PostgreSQL и скопируй **Connection String** (`postgresql://...`).
3. В настройках своего сервиса на **Render.com** → **Environment** добавь переменную:
   - `DATABASE_URL` = твоя строка подключения `postgresql://...`
   - `TOKEN_SECRET` = любая длинная случайная строка
4. Перезапусти сервис — в логах появится: `Хранилище: PostgreSQL подключен`.

### А что насчёт Firebase?
- **Firebase Auth + Firestore** хороши, если ты хочешь хостить **только фронтенд на GitHub Pages** вообще без собственного Node.js сервера (логин и сохранения пойдут напрямую в Google Firebase).
- Но для **живого мультиплеера (PvP / Кооп через WebSocket)** свой сервер `server.js` всё равно удобнее и дешевле — поэтому встроенный PostgreSQL + WebSocket даёт всё в одном месте без переписывания логики на Firebase.

## Локальный запуск

```bash
npm install
npm start
```

Открой `http://localhost:3000`.

## Деплой на GitHub + Render

1. Залей эту папку в новый репозиторий на GitHub (`git init && git add . && git commit -m "Iskra v2.1" && git push`).
2. На **Render.com** создай **Web Service** из этого репозитория.
3. **Build Command:** `npm install` · **Start Command:** `npm start`.
4. Добавь `TOKEN_SECRET` и `DATABASE_URL` в **Environment Variables**.
5. Получишь одну ссылку вида `https://iskra-game.onrender.com`, где работают игра, регистрация, постоянная база, таблица лидеров и онлайн-комнаты!
