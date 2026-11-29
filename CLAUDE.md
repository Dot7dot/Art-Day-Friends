# 維護須知（給之後改這個專案的人與 Claude）

Art Day 是純靜態網站（vanilla JS ES modules、GitHub Pages）。介面文字用繁體中文，使用者輸入的文字一律跳脫（`esc()`）。

## 每次「使用者看得到的更新」都要做

1. **在 `js/changelog.js` 的 `CHANGELOG` 陣列最上面新增一筆**：下一個版本號（目前最新的 + 1）、日期（YYYY-MM-DD）、幾行白話的重點（繁體中文）。
   - 這會讓每台裝置第一次打開時跳出「系統更新：第 N 版」，並出現在首頁的「更新公告」。
   - 只改內部、使用者看不到的東西（重構、測試）不用加。
2. **把 `sw.js` 的 `VERSION` 加一**；新增 JS 檔時也要加進 `PRECACHE`。
3. **只要改了 `supabase/schema.sql`（SQL 有變），提醒網站擁有者：到 Supabase SQL Editor 把整份 `schema.sql` 重新執行一次**（可重複執行，不會刪資料）。程式要能在還沒重新執行時優雅退回（例如顯示「請管理員更新資料庫」），不要整個壞掉。
4. 雲端（`js/backend-supabase.js`）與示範（`js/backend-local.js`）兩個後端要保持同樣的介面與規則。

## 其他提醒

- 貼文有兩種：圖片（`drawings.kind = 'image'`）與文字（`'text'`），共用 `public.drawings`。成就外框只看圖片上傳。
- 列表查詢不要選 `image` 欄位（只有 `fetchDrawingBlob` 會讀）；文字貼文沒有圖片。
- 設計：白底、淡橘線條、圓角平面；以手機（390px、Android 小螢幕）為主，同時要能在桌面使用，不可出現橫向捲動。
