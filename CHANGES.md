# Yangi versiya (v2 asosida)

Asos: siz yuborgan yangi `server__2_.js` va `index__2_.html` (lider paneli serverda, smayl hamyoni,
animatsion SVG smayllar, faqat haqiqiy o'yinchilar). Ularning hammasi saqlangan; ustiga quyidagilar qo'shildi.

## server.js
- Umumiy tezlik cheklovi (`RATE_MAX`, standart 120 so'rov/daqiqa) va `nosniff`/`no-referrer` sarlavhalari.
- `cleanName`: `&` ham almashtiriladi (`&#39;);alert(1)//` kabi HTML-entity orqali atributdan chiqib ketish yopildi).
- Eskirgan `lastKiss` olib tashlandi.

## index.html
- `cleanName` (klient): `&` almashtiriladi. Server bilan bir xil.
- `cleanImg`: avval `data:` bilan boshlangan har qanday qiymat o'tib ketardi (ichida `"` bo'lsa `src="..."` dan chiqib
  kod ishga tushirish mumkin edi). Endi faqat `https://...` yoki `data:image/...`, qo'shtirnoq/bo'shliq/`<>` siz.
- Ism chiqadigan `onerror`/`onclick` atributlari va HTML joylar `hx`/`hj` bilan ikkinchi qatlam himoyasiga o'tdi.
- Rol (Bosh lider/Lider) interfeysda serverdan kelgan qiymatga qarab chiqadi (avval "super" klientdagi qattiq ID ga bog'liq edi).

## Tekshirildi
- Server: spend, smile-buy, smile, gift-kiss, music (5 va 9), report, admin (lider qo'shish, ban, yurak), ban qilingan
  foydalanuvchi 403, botlink, tezlik cheklovi.
- HTML: JS sintaksisi, jsdom'da yuklanishda xato yo'q, zararli ism bilan onerror/onclick ishga tushmadi.

## Eslatma
- `.env` ga `ADMIN_ID=<sizning Telegram ID>` yozing (standart 8711342484). Klientdagi `SUPER_ADMIN_ID` faqat zaxira.
- `tables.js` hali ko'rilmagan.

## Profil statistikasi va reyting (musiqa kabi)
- Profilda 💋 va 😊 yoniga ham musiqadagidek "N o'rin" qo'shildi (🎵 va 💞 da avvaldan bor edi).
- Server: `/api/player` va `/api/me` javobiga `kissRank`, `smileRank` qo'shildi (reyting jadvali bilan bir xil formula).
- Reyting sarlavhalari o'zgarmadi: 💞 = "Eng ko'p yoqtirish" (muxlisni olish qoidasi bilan), 😊 = "Eng ko'p tabassum" (olingan smaylar; avval "muxlis" deb nomlangan edi).
- Eslatma: profildagi ❤️ (olingan sovg'alar soni) hali faqat brauzerda hisoblanadi, serverda saqlanmaydi, shuning uchun o'rni yo'q.
