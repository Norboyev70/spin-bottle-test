# Spin the Bottle — server (referal, yurak, kunlik bonus)

O'yin (`public/index.html`) va server bitta joyda ishlaydi. Server Telegram bergan ma'lumotni (initData) tekshiradi,
yurak hisobini saqlaydi va do'st 50 ta o'pishga yetganda taklif qilgan odamga mukofot beradi.

## 1. Bot va Mini App yaratish (Telegramda, @BotFather)
1. `/newbot` — bot yarating. Beriladigan **token** va **username** ni yozib oling.
2. Serverni internetga joylagach (2-qadam), `/newapp` — botni tanlang, o'yin manzilini (https://...) bering va **qisqa nom** (masalan `game`) yozing.
3. Havola shunday bo'ladi: `https://t.me/BOT_USERNAME/game` — shu havolani o'yinchilarga bering.

## 2. Serverni ishga tushirish
Telegram faqat **HTTPS** manzilni ochadi, shuning uchun hosting kerak (Railway, Render, Fly.io yoki VPS + Caddy/Nginx).

```bash
npm install
cp .env.example .env     # .env ichiga BOT_TOKEN, BOT_USERNAME, APP_SHORT_NAME ni yozing
npm start
```
Hostingda `.env` o'rniga shu qiymatlarni "Environment variables" bo'limiga kiriting.
**Muhim:** `data.sqlite` fayli saqlanib qoladigan joyda turishi kerak (Railway/Render'da "Volume/Disk" ulang va `DB_FILE=/data/data.sqlite` qiling),
aks holda har yangilashda hamma yurak va referallar o'chib ketadi.

## 3. Tekshirish
- `npm test` — server mantig'ini sinaydi (imzo tekshiruvi, referal bir marta berilishi, kunlik bonus).
- Kompyuterda sinash: `.env` da `DEV_MODE=1`, so'ng brauzerda `http://localhost:3000/?dev=111`
  (boshqa oynada `?dev=222&startapp=ref_111` — 111-o'yinchining taklifi bilan kirish). **DEV_MODE ni serverda hech qachon yoqmang.**

## Qanday ishlaydi
| Nima | Qayerda |
|---|---|
| Referal havola | `https://t.me/BOT/game?startapp=ref_<taklif qiluvchi ID>` |
| Do'st kirganda | o'yin `start_param` ni serverga yuboradi → `referrals` ga yoziladi (faqat YANGI o'yinchi, o'zini o'zi emas) |
| Mukofot | do'st `REF_KISS_TARGET` (50) o'pishga yetganda: oddiy +20, Premium +50 (`.env` da o'zgartiriladi), 1 marta |
| Yurak | serverda. Brauzer faqat KAMAYTIRA oladi (sovg'a/ramka); ko'paytirish faqat serverdan |
| Kunlik bonus | `/api/daily`, 24 soatda 1 marta |
| Liga (⭐ ball) va reyting | `/api/board`: haqiqiy o'yinchilar. ☰ → Reyting: «Eng ko'p o'pilganlar» (butun vaqt / hafta / kun) va «Eng ko'p yurak». Musiqa, juftlik va muxlis tablari «Tez orada» |

## Stollar (real vaqt, WebSocket `/ws`)
- O'yinchi kirganda bo'sh joyi bor tasodifiy stolga tushadi (hammasi to'la bo'lsa yangi stol ochiladi). Stolda 12 o'rin, **faqat haqiqiy o'yinchilar** (botlar yo'q). Kamida 2 kishi bo'lmaguncha o'yin boshlanmaydi.
- Navbat, shisha, kim kimga tushishi, tanlovlar (10 soniya), o'pish va ⭐ ball serverda hal qilinadi. Hamma stol o'yinchisida bir xil ko'rinadi.
- Chat stol ichida umumiy (oxirgi 40 xabar yangi kirganga ko'rsatiladi). Sovg'alar stoldagi hammaga uchib boradi.
- 🔄 tugmasi: «Tasodifiy stol» yoki lenta: **do'stlar** (taklif qilgan/qilingan o'yinchilar) qaysi stolda ekani, **sovg'a tashlangan stollar** (kim va qaysi sovg'ani tashlagani bilan), **yaqinda bo'lgan 5 ta stol**.
- Stol ichida kimdir chiqib ketsa va u raundda qatnashayotgan bo'lsa, raund bekor bo'lib navbat keyingisiga o'tadi.
- Railway WebSocket'ni qo'shimcha sozlamasiz qo'llab-quvvatlaydi. Server bitta nusxada ishlashi kerak (stollar xotirada turadi, qayta ishga tushsa stollar yangidan tuziladi, yurak va ballar bazada saqlanadi).

## Hozircha cheklovlar (bilib qo'ying)
- Liga hozir bitta umumiy ro'yxat: 8 soatlik davr, ligalar (Tosh/Temir...) va yuqoriga o'tish hali yo'q.
- O'pishlarni **o'yin brauzeri xabar qiladi** (`/api/kiss`, 2 soniyada 1 tadan ko'p emas). O'yin hozir bitta qurilmada sinov rejimida
  (boshqa o'yinchilar — namunaviy), shuning uchun haqiqiy ko'p o'yinchili serverga o'tganda o'pishni server o'zi sanashi kerak, aks holda
  hiyla qiladigan o'yinchi so'rovni qo'lda yuborib mukofot olishi mumkin.
- 10 ta maqtov (kunlik bonus sharti) brauzerda hisoblanadi; server faqat 24 soatlik cheklovni nazorat qiladi.
- Admin paneldagi "yurak berish" Telegram ichida serverga o'tmaydi (server faqat kamayishni qabul qiladi). Kerak bo'lsa `/api/admin/grant` qo'shiladi.
- Pullik paketlar (12 000 so'm va h.k.) hali to'lov tizimiga ulanmagan.
