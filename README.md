# TuffStream Desktop

Windows, macOS ve Linux için hafif IPTV istemcisi (Tauri 2 + Rust + Svelte). Xtream hesabı, canlı TV, filmler, cam tema.

- Rust arka yüz: Xtream istekleri + yerel ara sunucu (CORS / karışık içerik / HLS adres yeniden yazma)
- Oynatma uygulamanın içinde: hls.js ve mpegts.js (ilk aşama). Sonraki aşama: açılmayan biçimler için gömülü libmpv.
- Çalıştırma: `npm install && npm run tauri dev` — Derleme: `npm run tauri build`
- Linux için: `libwebkit2gtk-4.1-dev` gerekir.

Üçüncü taraf lisanslar: hls.js (Apache-2.0), mpegts.js (Apache-2.0), Tauri (MIT/Apache-2.0).
