const LS=(()=>{try{const s=window.localStorage;s.setItem('_t','1');s.removeItem('_t');return s}catch(e){const m={};return{getItem:k=>k in m?m[k]:null,setItem:(k,v)=>{m[k]=String(v)},removeItem:k=>{delete m[k]}}}})();
/* WinBack System — ชดเชยลูกค้าที่ Complaint ด้วยคูปอง QR
 * Prototype: เก็บข้อมูลใน localStorage (แทนฐานข้อมูล) และจำลองการส่งอีเมล/แจ้งเตือนมือถือในหน้า "กล่องแจ้งเตือน"
 * หน้าจอ: #/branch (ผู้จัดการสาขา) · #/area (ผู้จัดการเขต) · #/approve/<id> (ลิงก์อนุมัติ 1 แตะ) · #/cch (Report) · #/pos · #/inbox
 */
(() => {
  const D = window.WB_DATA;
  const CFG = {
    discountPct: D.config.discountPct || 0.15, // 15% ของยอดบิล
    freePerDay: 3,                // ออกเองได้ 3 ครั้ง/วัน ครั้งที่ 4+ ต้องขออนุมัติ
    approvalWhenOverQuota: true,  // โควต้าเดือนเต็มแล้ว ต้องขออนุมัติด้วย
    validDays: 30,
    areaAlertPct: 0.8,
  };
  const REASONS = ["อาหารออกช้า", "อาหารผิดออเดอร์", "คุณภาพอาหาร", "การบริการ", "ความสะอาด", "อื่น ๆ"];
  const KEY = "winback.v1";

  // ---------- reference data ----------
  const BR = {}; D.branches.forEach((b) => (BR[b.code] = b));
  const AMS = D.areaManagers.map((m, i) => ({ id: "am" + i, ...m, stores: m.stores.split(",").filter((s) => BR[s]) }));
  const AM_OF = {}; AMS.forEach((m) => m.stores.forEach((s) => { if (!AM_OF[s]) AM_OF[s] = m; }));
  // สาขาที่ไม่มีผู้จัดการเขต → ผู้จัดการแบรนด์เป็นผู้อนุมัติ (ทำเป็น "เขต" ระดับแบรนด์)
  Object.entries(D.brandManagers || {}).forEach(([brand, list]) => {
    const orphan = D.branches.filter((b) => b.brand === brand && !AM_OF[b.code]).map((b) => b.code);
    if (!orphan.length) return;
    const m = { id: "bm-" + brand, name: list.map((x) => x.name).join(", "), email: list.map((x) => x.email).join(", "), brand, stores: orphan, brandLevel: true };
    AMS.push(m); orphan.forEach((s) => (AM_OF[s] = m));
  });
  const CCH = D.cch;
  const brandName = (c) => (D.brands[c] ? D.brands[c].name : c);
  const brName = (code) => { const b = BR[code]; return b ? `${brandName(b.brand)} ${titleCase(b.name)}` : code; };
  function titleCase(s) { return /[a-z]/.test(s) ? s : s.replace(/^(STN|YO|HNM)-/, "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()); }

  // ---------- store ----------
  let S; // โหลดหลังประกาศ helper ทั้งหมด (ดูด้านล่าง)
  function load() {
    try { const s = JSON.parse(LS.getItem(KEY)); if (s && s.v === 1) return s; } catch (e) {}
    return seed();
  }
  function save() { LS.setItem(KEY, JSON.stringify(S)); }
  window.addEventListener("storage", (e) => { if (e.key === KEY) { S = load(); render(); } });

  // ---------- time helpers ----------
  const now = () => new Date();
  const dayKey = (d) => { d = new Date(d); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const monKey = (d) => dayKey(d).slice(0, 7);
  const TH_M = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  const fmtDT = (d) => { d = new Date(d); return `${d.getDate()} ${TH_M[d.getMonth()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} น.`; };
  const fmtD = (d) => { d = new Date(d); return `${d.getDate()} ${TH_M[d.getMonth()]} ${d.getFullYear() + 543}`; };
  const monLabel = (mk) => { const [y, m] = mk.split("-").map(Number); return `${TH_M[m - 1]} ${y + 543}`; };
  const baht = (n) => "฿" + Math.round(n).toLocaleString("th-TH");
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const uid = () => Math.random().toString(36).slice(2, 10);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // ---------- domain queries ----------
  const couponsOf = (code, pred = () => true) => S.coupons.filter((c) => c.branch === code && c.status !== "cancelled" && pred(c));
  const todayCount = (code) => couponsOf(code, (c) => dayKey(c.createdAt) === dayKey(now())).length;
  function usage(codes, mk = monKey(now())) {
    let times = 0, actual = 0, quota = 0, budget = 0, redeemed = 0;
    codes.forEach((code) => {
      const b = BR[code]; quota += b.quota; budget += b.budget;
      couponsOf(code, (c) => monKey(c.createdAt) === mk).forEach((c) => { times++; if (c.status === "redeemed") { redeemed++; actual += c.discount; } });
    });
    return { times, actual, quota, budget, redeemed };
  }
  const pendingOf = (code) => S.requests.find((r) => r.branch === code && r.status === "pending");
  function needsApproval(code) {
    const n = todayCount(code);
    if (n >= CFG.freePerDay) return { yes: true, why: `วันนี้สาขาออกคูปองไปแล้ว ${n} ครั้ง การออกเพิ่มในวันเดียวกันต้องได้รับอนุมัติก่อน` };
    const u = usage([code]);
    if (CFG.approvalWhenOverQuota && u.times >= u.quota) return { yes: true, why: `โควต้าเดือนนี้ของสาขาเต็มแล้ว (${u.times}/${u.quota} ครั้ง) ต้องได้รับอนุมัติก่อน` };
    return { yes: false };
  }
  function newCode(code) {
    let c; do { c = `WB-${code}-${String(Math.floor(1000 + Math.random() * 9000))}`; } while (S.coupons.some((x) => x.code === c));
    return c;
  }

  // ---------- notifications (จำลอง: ระบบจริงต่อ Email/Push ที่นี่) ----------
  function notify(kind, to, channels, subject, body, link) {
    channels.forEach((ch) => S.notes.unshift({ id: uid(), at: now().toISOString(), kind, ch, to, subject, body, link }));
    S.notes = S.notes.slice(0, 400);
  }
  const amTo = (m) => ({ role: "ผู้จัดการเขต", name: m.name, email: m.email, amId: m.id });
  const brTo = (code) => ({ role: "ผู้จัดการสาขา", name: brName(code), email: `สาขา ${code}`, branch: code });
  const cchTo = () => ({ role: "ทีม CCH", name: CCH.name, email: CCH.email });

  function afterIssue(c) {
    const am = AM_OF[c.branch], u = usage([c.branch]), au = am ? usage(am.stores) : null;
    notify("issued", cchTo(), ["email"], `[WinBack] ${brName(c.branch)} ออกคูปอง ${c.code}`,
      `สาขา: ${brName(c.branch)}\nเหตุผล: ${c.reason}${c.note ? " – " + c.note : ""}\nครั้งที่ ${todayCount(c.branch)} ของวัน${c.requestId ? " (ผู้จัดการเขตอนุมัติ)" : ""}\nโควต้าเดือนนี้: ${u.times}/${u.quota} ครั้ง · ส่วนลดจริง ${baht(u.actual)}/${baht(u.budget)}${u.times > u.quota ? "\n⚠ เกินโควต้าเดือนนี้แล้ว" : ""}`, "#/cch");
    // แจ้งเตือนเมื่อสาขาเกินโควต้า (ครั้งแรกที่เกิน)
    if (u.times === u.quota + 1) {
      const msg = `${brName(c.branch)} ใช้คูปองเกินโควต้าเดือน ${monLabel(monKey(now()))}: ${u.times}/${u.quota} ครั้ง`;
      notify("over", cchTo(), ["email"], "[WinBack] ⚠ สาขาเกินโควต้า", msg, "#/cch");
      if (am) notify("over", amTo(am), ["email", "mobile"], "[WinBack] ⚠ สาขาในเขตเกินโควต้า", msg, "#/area?m=" + am.id);
    }
    // แจ้งเตือนเมื่อทั้งเขตใช้เกิน 80%
    if (au && au.quota) {
      const flag = `area80-${am.id}-${monKey(now())}`;
      if (au.times / au.quota >= CFG.areaAlertPct && !S.flags[flag]) {
        S.flags[flag] = 1;
        const msg = `เขตของคุณใช้คูปองไปแล้ว ${pct(au.times, au.quota)}% ของโควต้าเดือนนี้ (${au.times}/${au.quota} ครั้ง · ${baht(au.actual)}/${baht(au.budget)})`;
        notify("area80", amTo(am), ["email", "mobile"], "[WinBack] แจ้งเตือน: ใช้เกิน 80% ของโควต้าเขต", msg, "#/area?m=" + am.id);
        notify("area80", cchTo(), ["email"], `[WinBack] เขต ${am.name} ใช้เกิน 80%`, msg, "#/cch");
      }
    }
  }

  // ---------- actions ----------
  function issue(code, reason, note, requestId) {
    const c = { id: uid(), code: newCode(code), branch: code, reason, note: note || "", pct: CFG.discountPct, createdAt: now().toISOString(),
      expiresAt: new Date(Date.now() + CFG.validDays * 864e5).toISOString(), status: "issued", requestId: requestId || null };
    S.coupons.push(c); afterIssue(c); save(); return c;
  }
  function requestApproval(code, reason, note, why) {
    const am = AM_OF[code];
    const r = { id: uid(), branch: code, reason, note: note || "", why, nth: todayCount(code) + 1, createdAt: now().toISOString(), status: "pending", amId: am && am.id };
    S.requests.push(r);
    const u = usage([code]);
    const body = `สาขา: ${brName(code)}\nครั้งที่ ${r.nth} ของวัน\nเหตุผล: ${reason}${note ? " – " + note : ""}\nส่วนลด: ${Math.round(CFG.discountPct * 100)}% ของยอดบิล\nโควต้าสาขาเดือนนี้: ${u.times}/${u.quota} ครั้ง · ${baht(u.actual)}/${baht(u.budget)}\n\nกด "อนุมัติ" ในลิงก์ได้ทันที (1 แตะ)`;
    if (am) notify("request", amTo(am), ["email", "mobile"], `[WinBack] ขออนุมัติคูปอง: ${brName(code)} (ครั้งที่ ${r.nth})`, body, "#/approve/" + r.id);
    notify("request", cchTo(), ["email"], `[WinBack] สำเนา: ${brName(code)} ขออนุมัติคูปองครั้งที่ ${r.nth}`, body, "#/cch");
    save(); return r;
  }
  function decide(id, ok, by) {
    const r = S.requests.find((x) => x.id === id);
    if (!r || r.status !== "pending") return null;
    r.status = ok ? "approved" : "rejected"; r.decidedAt = now().toISOString(); r.decidedBy = by;
    if (ok) { const c = issue(r.branch, r.reason, r.note, r.id); r.couponId = c.id; }
    const am = AMS.find((m) => m.id === r.amId);
    const subj = ok ? `[WinBack] อนุมัติแล้ว: คูปอง ${brName(r.branch)}` : `[WinBack] ไม่อนุมัติ: คำขอของ ${brName(r.branch)}`;
    const body = `สาขา: ${brName(r.branch)}\nเหตุผล: ${r.reason}\nผล: ${ok ? "อนุมัติ — QR ขึ้นบนจอสาขาแล้ว" : "ไม่อนุมัติ"}\nโดย: ${by}`;
    notify("decision", brTo(r.branch), ["mobile", "email"], subj, body, "#/branch?b=" + r.branch);
    if (am) notify("decision", amTo(am), ["email"], subj, body, "#/area?m=" + am.id);
    notify("decision", cchTo(), ["email"], subj, body, "#/cch");
    save(); return r;
  }
  function redeem(codeStr, bill, atBranch) {
    const c = S.coupons.find((x) => x.code === codeStr.trim().toUpperCase());
    if (!c) return { err: "ไม่พบคูปองนี้" };
    if (c.status === "redeemed") return { err: `คูปองนี้ใช้ไปแล้วเมื่อ ${fmtDT(c.redeemedAt)}` };
    if (c.status === "cancelled") return { err: "คูปองนี้ถูกยกเลิก" };
    if (new Date(c.expiresAt) < now()) return { err: "คูปองหมดอายุแล้ว" };
    if (atBranch && atBranch !== c.branch) return { err: `ใช้ได้เฉพาะสาขาที่ออก (${brName(c.branch)})` };
    if (!(bill > 0)) return { err: "กรุณาใส่ยอดบิล" };
    c.status = "redeemed"; c.redeemedAt = now().toISOString(); c.bill = bill; c.discount = Math.round(bill * c.pct * 100) / 100;
    save(); return { ok: c };
  }
  function dailySummary(dk = dayKey(now())) {
    const rows = {};
    S.coupons.filter((c) => c.status !== "cancelled" && dayKey(c.createdAt) === dk).forEach((c) => { (rows[c.branch] = rows[c.branch] || { n: 0, appr: 0 }); rows[c.branch].n++; if (c.requestId) rows[c.branch].appr++; });
    const lines = Object.entries(rows).sort((a, b) => b[1].n - a[1].n).map(([code, v]) => {
      const u = usage([code]); return `• ${brName(code)}: วันนี้ ${v.n} ใบ${v.appr ? ` (อนุมัติพิเศษ ${v.appr})` : ""} · เดือนนี้ ${u.times}/${u.quota} ครั้ง · ${baht(u.actual)}${u.times > u.quota ? " ⚠ เกินโควต้า" : ""}`;
    });
    const all = usage(D.branches.map((b) => b.code));
    const over = D.branches.filter((b) => { const u = usage([b.code]); return u.times > u.quota; }).length;
    const body = `สรุปคูปอง WinBack ประจำวันที่ ${fmtD(dk)}\nออกวันนี้ ${lines.length ? Object.values(rows).reduce((s, v) => s + v.n, 0) : 0} ใบ จาก ${lines.length} สาขา\n\n${lines.join("\n") || "— ไม่มีการออกคูปอง —"}\n\nภาพรวมเดือนนี้: ${all.times}/${all.quota} ครั้ง (${pct(all.times, all.quota)}%) · ส่วนลดจริง ${baht(all.actual)} จากงบ ${baht(all.budget)}\nสาขาที่เกินโควต้า: ${over} สาขา`;
    notify("daily", cchTo(), ["email"], `[WinBack] สรุปประจำวัน ${fmtD(dk)}`, body, "#/cch");
    S.flags["daily-" + dk] = 1; save();
  }

  // ---------- demo seed (ข้อมูลจำลองสำหรับสาธิต) ----------
  function seed() {
    const st = { v: 1, coupons: [], requests: [], notes: [], flags: {}, demo: true };
    let x = 20261215; const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    const t = now(), today = t.getDate();
    D.branches.forEach((b) => {
      const target = Math.floor(b.quota * (0.25 + rnd() * 0.75) + (rnd() < 0.06 ? 2 : 0));
      for (let i = 0; i < target; i++) {
        const day = 1 + Math.floor(rnd() * Math.max(1, today - 1));
        const d = new Date(t.getFullYear(), t.getMonth(), day, 11 + Math.floor(rnd() * 9), Math.floor(rnd() * 60));
        const c = { id: uid(), code: `WB-${b.code}-${1000 + Math.floor(rnd() * 9000)}`, branch: b.code, reason: REASONS[Math.floor(rnd() * 5)], note: "", pct: CFG.discountPct,
          createdAt: d.toISOString(), expiresAt: new Date(+d + CFG.validDays * 864e5).toISOString(), status: "issued", requestId: null };
        if (rnd() < 0.7) { c.status = "redeemed"; c.redeemedAt = new Date(+d + 864e5 * Math.floor(rnd() * 6)).toISOString(); c.bill = Math.round((b.perCoupon / CFG.discountPct) * (0.6 + rnd() * 0.9)); c.discount = Math.round(c.bill * c.pct); }
        st.coupons.push(c);
      }
    });
    // สาขาตัวอย่าง: วันนี้ออกไปแล้ว 3 ครั้ง (ครั้งถัดไปต้องขออนุมัติ)
    const demo = BR["29075"] ? "29075" : D.branches[0].code;
    st.coupons = st.coupons.filter((c) => c.branch !== demo);
    const d0 = new Date(t.getFullYear(), t.getMonth(), Math.max(1, today - 4), 13, 20), bill0 = Math.round(BR[demo].perCoupon / CFG.discountPct);
    st.coupons.push({ id: uid(), code: `WB-${demo}-3187`, branch: demo, reason: REASONS[0], note: "", pct: CFG.discountPct, createdAt: d0.toISOString(), expiresAt: new Date(+d0 + CFG.validDays * 864e5).toISOString(),
      status: "redeemed", redeemedAt: new Date(+d0 + 2 * 864e5).toISOString(), bill: bill0, discount: Math.round(bill0 * CFG.discountPct), requestId: null });
    [0, 1, 2].forEach((i) => {
      const d = new Date(t.getFullYear(), t.getMonth(), today, Math.max(9, t.getHours() - 3 + i), 5 + i * 17);
      st.coupons.push({ id: uid(), code: `WB-${demo}-${4101 + i}`, branch: demo, reason: REASONS[i], note: "", pct: CFG.discountPct, createdAt: d.toISOString(), expiresAt: new Date(+d + CFG.validDays * 864e5).toISOString(), status: "issued", requestId: null });
    });
    st.demoBranch = demo;
    return st;
  }

  S = load();

  // ---------- UI helpers ----------
  const $app = document.getElementById("app");
  const toast = (m) => { const t = document.getElementById("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2400); };
  const barCls = (a, b) => (b && a > b ? "over" : b && a / b >= CFG.areaAlertPct ? "warn" : "");
  const bar = (a, b, mini) => `<div class="${mini ? "minibar" : "bar"} ${barCls(a, b)}"><i style="width:${Math.min(100, pct(a, b))}%"></i></div>`;
  const route = () => { const h = location.hash.slice(1) || "/branch"; const [p, q] = h.split("?"); return { parts: p.split("/").filter(Boolean), q: new URLSearchParams(q || "") }; };
  const go = (h) => { if (location.hash === h) render(); else location.hash = h; };
  const ui = { branch: LS.getItem("wb.branch") || S.demoBranch || D.branches[0].code, am: LS.getItem("wb.am") || null, reason: null, note: "", showCoupon: null, sort: "ratio", brandF: "", q: "", inboxF: "all" };
  if (!ui.am) ui.am = (AM_OF[ui.branch] || AMS[0]).id;

  function demobar(active) {
    const pendingAll = S.requests.filter((r) => r.status === "pending").length;
    const amPending = S.requests.filter((r) => r.status === "pending" && r.amId === ui.am).length;
    const isArea = active === "area";
    const curBrand = isArea ? (AMS.find((m) => m.id === ui.am) || AMS[0]).brand : (BR[ui.branch] || D.branches[0]).brand;
    const brOpts = Object.values(D.brands).filter((br) => !isArea || AMS.some((m) => m.brand === br.code)).map((br) => `<option value="${br.code}" ${br.code === curBrand ? "selected" : ""}>${esc(br.name)}</option>`).join("");
    const bOpts = D.branches.filter((b) => b.brand === curBrand).map((b) => `<option value="${b.code}" ${b.code === ui.branch ? "selected" : ""}>${b.code} · ${esc(titleCase(b.name))}</option>`).join("");
    const aOpts = AMS.filter((m) => m.brand === curBrand).map((m) => `<option value="${m.id}" ${m.id === ui.am ? "selected" : ""}>${esc(brandName(m.brand))} · ${esc(m.name)}${m.brandLevel ? " (ผจก.แบรนด์)" : ""}</option>`).join("");
    const unread = S.notes.length;
    document.getElementById("demobar").innerHTML = `
      <span class="tag">มุมมอง</span>
      <a href="#/branch" class="${active === "branch" ? "on" : ""}">ผู้จัดการสาขา</a>
      <a href="#/area" class="${active === "area" ? "on" : ""}">ผู้จัดการเขต${amPending ? `<span class="badge">${amPending}</span>` : ""}</a>
      <a href="#/pos" class="${active === "pos" ? "on" : ""}">POS</a>
      <a href="#/cch" class="${active === "cch" ? "on" : ""}">Report CCH${pendingAll ? `<span class="badge">${pendingAll}</span>` : ""}</a>
      <a href="#/inbox" class="${active === "inbox" ? "on" : ""}">กล่องแจ้งเตือน<span class="badge">${unread}</span></a>
      <span class="sp"></span>
      ${active === "branch" || active === "pos" || isArea ? `<select id="selBrand" title="เลือกแบรนด์" aria-label="เลือกแบรนด์">${brOpts}</select>` : ""}
      ${active === "branch" || active === "pos" ? `<select id="selBranch" aria-label="เลือกสาขา" title="เลือกสาขา (ระบบจริง: ตามบัญชีที่ล็อกอิน)">${bOpts}</select>` : ""}
      ${active === "area" ? `<select id="selAm" aria-label="เลือกผู้จัดการเขต" title="เลือกผู้จัดการเขต (ระบบจริง: ตามบัญชีที่ล็อกอิน)">${aOpts}</select>` : ""}
      <a href="#" id="reset" title="ล้างข้อมูลและสร้างข้อมูลจำลองใหม่">↺ รีเซ็ต</a>`;
    const sbr = document.getElementById("selBrand"); if (sbr) sbr.onchange = () => {
      if (isArea) { const m = AMS.find((x) => x.brand === sbr.value); if (m) { ui.am = m.id; LS.setItem("wb.am", ui.am); } }
      else { const b = D.branches.find((x) => x.brand === sbr.value); if (b) { ui.branch = b.code; LS.setItem("wb.branch", ui.branch); ui.reason = null; ui.showCoupon = null; } }
      render();
    };
    const sb = document.getElementById("selBranch"); if (sb) sb.onchange = () => { ui.branch = sb.value; LS.setItem("wb.branch", ui.branch); ui.reason = null; ui.showCoupon = null; render(); };
    const sa = document.getElementById("selAm"); if (sa) sa.onchange = () => { ui.am = sa.value; LS.setItem("wb.am", ui.am); render(); };
    document.getElementById("reset").onclick = (e) => { e.preventDefault(); if (true) { LS.removeItem(KEY); S = load(); save(); ui.showCoupon = null; render(); toast("รีเซ็ตข้อมูลจำลองแล้ว"); } };
  }

  // ---------- screen 1/2/4: ผู้จัดการสาขา ----------
  function couponCard(c) {
    const by = c.requestId ? S.requests.find((r) => r.id === c.requestId) : null;
    return `
      <div class="coupon">
        <div class="t">คูปอง Winback · ส่วนลด ${Math.round(c.pct * 100)}% ของยอดบิล</div>
        <div class="qr">${WBQR.svg(c.code, 190)}</div>
        <div class="scan">สแกน QR นี้ที่ POS เพื่อใช้ส่วนลด</div>
        <div class="code">${c.code}</div>
        <div class="small">ใช้ได้ 1 ครั้ง · ภายใน ${CFG.validDays} วัน (ถึง ${fmtD(c.expiresAt)}) · เฉพาะสาขาที่ออก</div>
      </div>
      <div class="card">
        <div class="kv"><b>สาขา:</b> ${esc(brName(c.branch))}</div>
        <div class="kv"><b>เหตุผล:</b> ${esc(c.reason)}${c.note ? " – " + esc(c.note) : ""}</div>
        <div class="kv"><b>${by ? "อนุมัติโดย:" : "ออกโดย:"}</b> ${by ? "ผู้จัดการเขต (" + esc(by.decidedBy) + ")" : "ผู้จัดการสาขา (ภายในสิทธิ์ 3 ครั้ง/วัน)"}</div>
        <div class="kv"><b>เวลา:</b> ${fmtDT(c.createdAt)}</div>
      </div>
      <div class="banner green"><b>ส่งอีเมลอัตโนมัติแล้ว</b>${by ? "ผู้จัดการสาขา · ผู้จัดการเขต · ทีม CCH" : "ทีม CCH (รายงานการใช้คูปอง)"}</div>`;
  }

  function viewBranch() {
    const code = ui.branch, b = BR[code];
    const pend = pendingOf(code);
    // คำขอที่เพิ่งได้รับอนุมัติ/ปฏิเสธ และสาขายังไม่ได้รับทราบ → แสดงผลทันที (ไม่ต้องกดรีเฟรช)
    const fresh = S.requests.filter((r) => r.branch === code && r.status !== "pending" && r.status !== "cancelled" && !r.ack).pop();
    let body = "";
    if (pend) {
      const am = AMS.find((m) => m.id === pend.amId);
      body = `
        <div class="banner amber" style="text-align:center"><div class="pulse"></div><b>รอผู้จัดการเขตอนุมัติ</b>${esc(pend.why)}</div>
        <div class="card">
          <div class="kv"><b>สาขา:</b> ${esc(brName(code))}</div>
          <div class="kv"><b>เหตุผล:</b> ${esc(pend.reason)}${pend.note ? " – " + esc(pend.note) : ""}</div>
          <div class="kv"><b>ส่วนลด:</b> ${Math.round(CFG.discountPct * 100)}% ของยอดบิล</div>
          <div class="kv"><b>ขอเมื่อ:</b> ${fmtDT(pend.createdAt)}</div>
        </div>
        <div class="hint">ส่งคำขอทางอีเมลและแจ้งเตือนมือถือถึง ${esc(am ? (am.brandLevel ? "ผู้จัดการแบรนด์" : "ผู้จัดการเขต") + " " + am.name : "ผู้อนุมัติ")} แล้ว<br>หน้านี้จะเปลี่ยนเป็น QR ให้อัตโนมัติเมื่อได้รับอนุมัติ</div>
        <button class="btn" id="simApprove">จำลอง: ผู้จัดการเขตกดอนุมัติ</button>
        <button class="btn ghost" id="cancelReq">ยกเลิกคำขอ</button>`;
    } else if (fresh) {
      if (fresh.status === "approved") {
        const c = S.coupons.find((x) => x.id === fresh.couponId);
        body = couponCard(c) + `<button class="btn" id="ackNew">ออกคูปองใบใหม่</button>`;
      } else {
        body = `<div class="banner red"><b>ผู้จัดการเขตไม่อนุมัติ</b>คำขอเมื่อ ${fmtDT(fresh.createdAt)} (${esc(fresh.reason)}) ไม่ได้รับอนุมัติ โปรดดูแลลูกค้าด้วยวิธีอื่นหรือติดต่อผู้จัดการเขต</div>
          <button class="btn" id="ackNew">กลับหน้าหลัก</button>`;
      }
    } else if (ui.showCoupon) {
      const c = S.coupons.find((x) => x.id === ui.showCoupon);
      body = couponCard(c) + `<button class="btn" id="newOne">ออกคูปองใบใหม่</button>`;
    } else {
      const n = todayCount(code), u = usage([code]), need = needsApproval(code);
      const other = ui.reason === "อื่น ๆ";
      const ready = ui.reason && (!other || ui.note.trim());
      const today = couponsOf(code, (c) => dayKey(c.createdAt) === dayKey(now())).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      body = `
        <div class="card">
          <div class="lbl">สาขาของคุณ</div>
          <div class="big">${esc(brName(code))}</div>
          <div class="small">วันนี้ออกคูปองไปแล้ว ${n} ครั้ง ${n >= CFG.freePerDay ? '<span class="pill amber">ต้องขออนุมัติ</span>' : `<span class="pill grey">ออกเองได้อีก ${CFG.freePerDay - n} ครั้ง</span>`}</div>
        </div>
        <div class="card">
          <div class="row"><span style="font-size:14px">โควต้าสาขาเดือนนี้</span><b>${pct(u.times, u.quota)}%</b></div>
          ${bar(u.times, u.quota)}
          <div class="small">ใช้แล้ว ${u.times}/${u.quota} ครั้ง · ส่วนลดจริง ${baht(u.actual)}/${baht(u.budget)}</div>
        </div>
        <div class="sec">1. เหตุผลการใช้งาน</div>
        <div class="grid2">${REASONS.map((r) => `<button class="chip ${ui.reason === r ? "on" : ""}" data-r="${r}">${r}</button>`).join("")}</div>
        ${other ? `<input class="note" id="note" placeholder="ระบุเหตุผลสั้น ๆ" value="${esc(ui.note)}" maxlength="80">` : ""}
        <div class="sec">2. ส่วนลดคูปอง</div>
        <div class="fixed"><b>${Math.round(CFG.discountPct * 100)}%</b><span class="small">ของยอดบิล (อัตราเดียว)</span></div>
        <button class="btn ${need.yes ? "amber" : ""}" id="go" ${ready ? "" : "disabled"}>${need.yes ? "ขออนุมัติจากผู้จัดการเขต" : "ออกคูปอง (QR)"}</button>
        <div class="hint">${need.yes ? esc(need.why) : `วันนี้ใช้ไปแล้ว: ครั้งที่ ${CFG.freePerDay + 1} เป็นต้นไปต้องให้ผู้จัดการเขตอนุมัติ`}</div>
        ${today.length ? `<div class="sec">คูปองที่ออกวันนี้</div><div class="card list">${today.map((c) => `<div class="it row"><div><b style="font-size:14px">${c.code}</b><div class="small">${fmtDT(c.createdAt)} · ${esc(c.reason)}${c.requestId ? " · อนุมัติพิเศษ" : ""}</div></div><div>${c.status === "redeemed" ? `<span class="pill green">ใช้แล้ว ${baht(c.discount)}</span>` : `<button class="chip" style="padding:5px 10px" data-show="${c.id}">ดู QR</button>`}</div></div>`).join("")}</div>` : ""}`;
    }
    $app.innerHTML = `<div class="wrap"><div class="phone"><div class="hdr"><small>CCH · ผู้จัดการสาขา</small><h1>Winback System</h1></div><div class="body">${body}</div></div></div>`;

    $app.querySelectorAll("[data-r]").forEach((el) => (el.onclick = () => { ui.reason = el.dataset.r; render(); if (ui.reason === "อื่น ๆ") document.getElementById("note")?.focus(); }));
    const note = document.getElementById("note"); if (note) note.oninput = () => { ui.note = note.value; document.getElementById("go").disabled = !note.value.trim(); };
    $app.querySelectorAll("[data-show]").forEach((el) => (el.onclick = () => { ui.showCoupon = el.dataset.show; render(); }));
    const goBtn = document.getElementById("go");
    if (goBtn) goBtn.onclick = () => {
      const need = needsApproval(code), r = ui.reason, nt = r === "อื่น ๆ" ? ui.note.trim() : "";
      if (need.yes) { requestApproval(code, r, nt, need.why); toast("ส่งคำขออนุมัติแล้ว (อีเมล + มือถือ)"); }
      else { const c = issue(code, r, nt); ui.showCoupon = c.id; toast("ออกคูปองแล้ว"); }
      ui.reason = null; ui.note = ""; render(); window.scrollTo(0, 0);
    };
    const sim = document.getElementById("simApprove"); if (sim) sim.onclick = () => { decide(pend.id, true, (AMS.find((m) => m.id === pend.amId) || {}).name || "ผู้จัดการเขต"); render(); };
    const cancel = document.getElementById("cancelReq"); if (cancel) cancel.onclick = () => { pend.status = "cancelled"; pend.ack = true; save(); toast("ยกเลิกคำขอแล้ว"); render(); };
    const ack = document.getElementById("ackNew"); if (ack) ack.onclick = () => { fresh.ack = true; save(); render(); };
    const nw = document.getElementById("newOne"); if (nw) nw.onclick = () => { ui.showCoupon = null; render(); };
  }

  // ---------- screen 3: ผู้จัดการเขต ----------
  function viewArea(focusId) {
    let am = AMS.find((m) => m.id === ui.am) || AMS[0];
    if (focusId) { const r = S.requests.find((x) => x.id === focusId); if (r && r.amId) { am = AMS.find((m) => m.id === r.amId) || am; ui.am = am.id; } }
    const pend = S.requests.filter((r) => r.status === "pending" && r.amId === am.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const done = S.requests.filter((r) => r.amId === am.id && (r.status === "approved" || r.status === "rejected") && dayKey(r.decidedAt) === dayKey(now())).reverse();
    const focused = focusId && S.requests.find((x) => x.id === focusId);
    const au = usage(am.stores);
    const rows = am.stores.map((s) => ({ s, u: usage([s]) })).sort((a, b) => b.u.times / b.u.quota - a.u.times / a.u.quota || b.u.times - a.u.times);
    const pendSet = new Set(pend.map((r) => r.branch));
    const reqCard = (r) => { const u = usage([r.branch]); return `
      <div class="card ${focusId === r.id ? "focus" : ""}">
        <div class="row"><b>${esc(brName(r.branch))}</b><span class="pill amber">ครั้งที่ ${r.nth} ของวัน</span></div>
        <div class="kv"><b>เหตุผล:</b> ${esc(r.reason)}${r.note ? " – " + esc(r.note) : ""}</div>
        <div class="kv"><b>ส่วนลด:</b> ${Math.round(CFG.discountPct * 100)}% ของยอดบิล</div>
        <div class="kv"><b>ขอเมื่อ:</b> ${fmtDT(r.createdAt)}</div>
        <div class="small" style="margin-top:4px">โควต้าสาขาเดือนนี้ ${u.times}/${u.quota} ครั้ง · ${baht(u.actual)}/${baht(u.budget)}${u.times >= u.quota ? ' <span class="pill red">เต็มโควต้า</span>' : ""}</div>
        <div class="grid2" style="margin-top:10px"><button class="btn ghost sm" data-no="${r.id}">ไม่อนุมัติ</button><button class="btn sm" data-ok="${r.id}">อนุมัติ</button></div>
      </div>`; };
    const focusDone = focused && focused.status !== "pending" ? `<div class="banner ${focused.status === "approved" ? "green" : "red"}"><b>${focused.status === "approved" ? "อนุมัติแล้ว" : focused.status === "rejected" ? "ไม่อนุมัติแล้ว" : "คำขอถูกยกเลิก"}</b>${esc(brName(focused.branch))} · ${focused.decidedAt ? fmtDT(focused.decidedAt) : ""}</div>` : "";
    const title = pend.length ? `รออนุมัติ ${pend.length} รายการ` : "ไม่มีคำขอรออนุมัติ";
    $app.innerHTML = `<div class="wrap"><div class="phone"><div class="hdr"><small>Winback System · ${am.brandLevel ? "ผู้จัดการแบรนด์" : "ผู้จัดการเขต"} · ${esc(brandName(am.brand))}</small><h1>${title}</h1></div><div class="body">
      ${focusDone}
      ${pend.map(reqCard).join("")}
      <div class="card">
        <div class="row"><span style="font-size:14px">โควตาเขตเดือนนี้ (${am.stores.length} สาขา)</span><b>${pct(au.times, au.quota)}%</b></div>
        ${bar(au.times, au.quota)}
        <div class="small">ใช้แล้ว ${au.times}/${au.quota} ครั้ง · ส่วนลดที่ใช้จริง ${baht(au.actual)} จาก ${baht(au.budget)}</div>
        ${au.times / au.quota >= CFG.areaAlertPct ? `<div class="banner amber" style="margin:8px 0 0;padding:8px 12px"><b style="font-size:13px;display:inline">แจ้งเตือน:</b> ใช้เกิน ${Math.round(CFG.areaAlertPct * 100)}% ของโควต้าเขตแล้ว</div>` : ""}
      </div>
      <div class="sec">ทุกสาขาในเขต (ครั้ง / โควต้า ${au.quota})</div>
      ${rows.map(({ s, u }) => `<div class="card" style="padding:10px 14px;${pendSet.has(s) ? "border-color:var(--amber)" : ""}">
        <div class="row"><span style="font-size:14px">${esc(titleCase(BR[s].name))} ${pendSet.has(s) ? '<span class="pill amber">ขออนุมัติ</span>' : ""}</span>
        <span class="small" style="${u.times >= u.quota ? "color:var(--red);font-weight:700" : u.times / u.quota >= CFG.areaAlertPct ? "color:var(--amber);font-weight:700" : ""}">${u.times}/${u.quota} ครั้ง · ${baht(u.actual)}</span></div>
        ${bar(u.times, u.quota)}</div>`).join("")}
      ${done.length ? `<div class="sec">ตัดสินใจวันนี้</div><div class="card list">${done.map((r) => `<div class="it row"><span style="font-size:14px">${esc(titleCase(BR[r.branch].name))} · ${esc(r.reason)}</span><span class="pill ${r.status === "approved" ? "green" : "red"}">${r.status === "approved" ? "อนุมัติ" : "ไม่อนุมัติ"} ${new Date(r.decidedAt).toTimeString().slice(0, 5)}</span></div>`).join("")}</div>` : ""}
      <div class="hint">ผู้รับแจ้งเตือน: ${esc(am.email)}</div>
    </div></div></div>`;
    $app.querySelectorAll("[data-ok]").forEach((el) => (el.onclick = () => { decide(el.dataset.ok, true, am.name); toast("อนุมัติแล้ว — QR ขึ้นที่จอสาขาทันที"); render(); }));
    $app.querySelectorAll("[data-no]").forEach((el) => (el.onclick = () => { decide(el.dataset.no, false, am.name); toast("บันทึก: ไม่อนุมัติ"); render(); }));
  }

  // ---------- POS ----------
  function viewPos() {
    const code = ui.branch;
    const open = couponsOf(code, (c) => c.status === "issued" && new Date(c.expiresAt) > now()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    $app.innerHTML = `<div class="wrap"><div class="phone"><div class="hdr"><small>POS · ${esc(brName(code))}</small><h1>สแกนคูปอง WinBack</h1></div><div class="body">
      <div class="card"><div class="lbl">รหัสคูปอง (สแกน QR หรือพิมพ์)</div><input class="note" id="pc" placeholder="WB-xxxxx-xxxx" autocomplete="off" style="text-transform:uppercase">
      <div class="lbl" style="margin-top:10px">ยอดบิลก่อนส่วนลด (บาท)</div><input class="note" id="pb" type="number" inputmode="decimal" min="0" placeholder="0">
      <div id="pr" class="small" style="margin-top:8px"></div>
      <button class="btn" id="pgo">ใช้ส่วนลด ${Math.round(CFG.discountPct * 100)}%</button></div>
      ${open.length ? `<div class="sec">คูปองของสาขาที่ยังไม่ถูกใช้ (กดเพื่อจำลองการสแกน)</div><div class="card list">${open.map((c) => `<div class="it row"><b style="font-size:14px">${c.code}</b><button class="chip" style="padding:5px 10px" data-fill="${c.code}">สแกน</button></div>`).join("")}</div>` : ""}
      <div class="hint">ระบบจริง: POS เรียก API ตรวจคูปอง → คืนค่าส่วนลด → บันทึกยอดส่วนลดจริงเข้า Report อัตโนมัติ</div>
    </div></div></div>`;
    const pc = document.getElementById("pc"), pb = document.getElementById("pb"), pr = document.getElementById("pr");
    const preview = () => { const v = +pb.value; pr.textContent = v > 0 ? `ส่วนลด ${baht(v * CFG.discountPct)} → ลูกค้าชำระ ${baht(v * (1 - CFG.discountPct))}` : ""; };
    pb.oninput = preview;
    $app.querySelectorAll("[data-fill]").forEach((el) => (el.onclick = () => { pc.value = el.dataset.fill; pb.focus(); }));
    document.getElementById("pgo").onclick = () => {
      const r = redeem(pc.value, +pb.value, code);
      if (r.err) { pr.innerHTML = `<span style="color:var(--red);font-weight:700">✕ ${esc(r.err)}</span>`; return; }
      toast(`ใช้คูปองสำเร็จ ส่วนลด ${baht(r.ok.discount)}`); render();
    };
  }

  // ---------- Report CCH ----------
  function viewCch() {
    const mk = monKey(now());
    const all = D.branches.map((b) => ({ b, u: usage([b.code]), am: AM_OF[b.code] }));
    const tot = usage(D.branches.map((b) => b.code));
    const over = all.filter((r) => r.u.times > r.u.quota), near = all.filter((r) => r.u.times <= r.u.quota && r.u.times / r.u.quota >= CFG.areaAlertPct);
    const monReq = S.requests.filter((r) => monKey(r.createdAt) === mk);
    const reqStat = { approved: 0, rejected: 0, pending: 0, cancelled: 0 }; monReq.forEach((r) => reqStat[r.status]++);
    const monC = S.coupons.filter((c) => c.status !== "cancelled" && monKey(c.createdAt) === mk);
    const reasons = {}; monC.forEach((c) => (reasons[c.reason] = (reasons[c.reason] || 0) + 1));
    const maxR = Math.max(1, ...Object.values(reasons));
    const brands = Object.values(D.brands).map((br) => { const codes = D.branches.filter((b) => b.brand === br.code).map((b) => b.code); return { br, u: usage(codes), n: codes.length, over: all.filter((r) => r.b.brand === br.code && r.u.times > r.u.quota).length }; });
    const areas = AMS.map((m) => ({ m, u: usage(m.stores) })).sort((a, b) => b.u.times / b.u.quota - a.u.times / a.u.quota);
    let rows = all.filter((r) => (!ui.brandF || r.b.brand === ui.brandF) && (!ui.q || (r.b.name + r.b.code + (r.am ? r.am.name : "")).toLowerCase().includes(ui.q.toLowerCase())));
    const sorters = { ratio: (a, b) => b.u.times / b.u.quota - a.u.times / a.u.quota, times: (a, b) => b.u.times - a.u.times, actual: (a, b) => b.u.actual - a.u.actual, name: (a, b) => a.b.name.localeCompare(b.b.name) };
    rows.sort(sorters[ui.sort] || sorters.ratio);
    const feed = S.notes.filter((n) => n.to.role === "ทีม CCH").slice(0, 8);
    const status = (u) => (u.times > u.quota ? '<span class="pill red">เกินโควต้า</span>' : u.times / u.quota >= CFG.areaAlertPct ? '<span class="pill amber">ใกล้เต็ม</span>' : '<span class="pill green">ปกติ</span>');

    $app.innerHTML = `<div class="wrap wide">
      <div class="row" style="flex-wrap:wrap"><h2>Report การใช้คูปอง WinBack · ${monLabel(mk)}</h2>
        <div class="toolbar"><button class="btn ghost" id="daily">ส่งสรุปประจำวันให้ CCH</button><button class="btn" id="csv">คัดลอก CSV</button></div></div>
      ${S.demo ? `<div class="banner amber" style="padding:8px 14px"><b style="display:inline;font-size:13.5px">โหมดสาธิต:</b> ตัวเลขการใช้คูปองเป็นข้อมูลจำลอง · โควต้าและงบจาก WinBack_Quota.xlsx · ผู้อนุมัติจากหน้า "ผู้รับผิดชอบสาขา" ใน Customer Centricity Hub</div>` : ""}
      <div class="kpis">
        <div class="kpi"><div class="lbl">คูปองที่ออกเดือนนี้</div><div class="v">${tot.times.toLocaleString()}</div><div class="s">จากโควต้า ${tot.quota.toLocaleString()} ครั้ง (${pct(tot.times, tot.quota)}%)</div>${bar(tot.times, tot.quota)}</div>
        <div class="kpi"><div class="lbl">ส่วนลดที่ใช้จริง</div><div class="v">${baht(tot.actual)}</div><div class="s">จากงบ ${baht(tot.budget)} (${pct(tot.actual, tot.budget)}%)</div>${bar(tot.actual, tot.budget)}</div>
        <div class="kpi"><div class="lbl">ลูกค้ากลับมาใช้คูปอง</div><div class="v">${pct(tot.redeemed, tot.times)}%</div><div class="s">${tot.redeemed.toLocaleString()} จาก ${tot.times.toLocaleString()} ใบ</div></div>
        <div class="kpi"><div class="lbl">สาขาเกินโควต้า</div><div class="v" style="color:var(--red)">${over.length}</div><div class="s">ใกล้เต็ม (≥${Math.round(CFG.areaAlertPct * 100)}%) อีก ${near.length} สาขา</div></div>
        <div class="kpi"><div class="lbl">คำขออนุมัติ (ครั้งที่ 4+)</div><div class="v">${monReq.length}</div><div class="s">อนุมัติ ${reqStat.approved} · ไม่อนุมัติ ${reqStat.rejected} · รอ ${reqStat.pending}</div></div>
      </div>
      <div class="cols">
        <div class="card">
          <div class="toolbar">
            <h3 style="margin:0 8px 0 0">รายสาขา</h3>
            <select id="fb"><option value="">ทุกแบรนด์</option>${Object.values(D.brands).map((br) => `<option value="${br.code}" ${ui.brandF === br.code ? "selected" : ""}>${esc(br.name)}</option>`).join("")}</select>
            <input id="fq" placeholder="ค้นหาสาขา / รหัส / ผู้จัดการเขต" value="${esc(ui.q)}">
            <span class="small">${rows.length} สาขา</span>
          </div>
          <div class="tbl-wrap"><table>
            <thead><tr><th data-s="name">สาขา</th><th>ผู้จัดการเขต</th><th class="n" data-s="times">ครั้ง/โควต้า ▾</th><th data-s="ratio">การใช้</th><th class="n" data-s="actual">ส่วนลดจริง/งบ</th><th>สถานะ</th></tr></thead>
            <tbody>${rows.map((r) => `<tr><td><b>${esc(titleCase(r.b.name))}</b><div class="small">${esc(brandName(r.b.brand))} · ${r.b.code}${r.b.status && r.b.status !== "Existing" ? " · " + esc(r.b.status) : ""}</div></td>
              <td class="small">${r.am ? esc(r.am.name) : "-"}</td><td class="n">${r.u.times}/${r.u.quota}</td><td>${bar(r.u.times, r.u.quota, 1)}<span class="small">${pct(r.u.times, r.u.quota)}%</span></td>
              <td class="n">${baht(r.u.actual)}<div class="small">/${baht(r.u.budget)}</div></td><td>${status(r.u)}</td></tr>`).join("")}</tbody>
          </table></div>
        </div>
        <div>
          <div class="card"><h3>รายแบรนด์</h3><table><thead><tr><th>แบรนด์</th><th class="n">ครั้ง/โควต้า</th><th class="n">ส่วนลดจริง</th><th class="n">เกิน</th></tr></thead><tbody>
            ${brands.map((x) => `<tr><td>${esc(x.br.name)}<div class="small">${x.n} สาขา</div></td><td class="n">${x.u.times}/${x.u.quota}<div>${bar(x.u.times, x.u.quota, 1)}</div></td><td class="n">${baht(x.u.actual)}<div class="small">/${baht(x.u.budget)}</div></td><td class="n">${x.over ? `<span class="pill red">${x.over}</span>` : "0"}</td></tr>`).join("")}
          </tbody></table></div>
          <div class="card"><h3>เขตที่ใช้สูงสุด</h3>${areas.slice(0, 6).map((a) => `<div style="margin-bottom:6px"><div class="row"><span style="font-size:13.5px">${esc(a.m.name)} <span class="small">· ${esc(brandName(a.m.brand))}</span></span><span class="small">${a.u.times}/${a.u.quota} (${pct(a.u.times, a.u.quota)}%)</span></div>${bar(a.u.times, a.u.quota)}</div>`).join("")}</div>
          <div class="card"><h3>เหตุผลการใช้คูปอง</h3>${Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="row" style="font-size:13.5px"><span style="width:120px">${esc(k)}</span><div class="minibar" style="flex:1;width:auto"><i style="width:${(v / maxR) * 100}%;background:var(--red)"></i></div><span class="small" style="width:40px;text-align:right">${v}</span></div>`).join("")}</div>
          <div class="card"><h3>แจ้งเตือนล่าสุดถึงทีม CCH</h3><div class="list">${feed.map((n) => `<div class="it"><div class="small">${fmtDT(n.at)}</div><div style="font-size:13.5px">${esc(n.subject.replace("[WinBack] ", ""))}</div></div>`).join("") || '<div class="small">ยังไม่มี</div>'}</div>
            <div class="small" style="margin-top:8px">ระบบส่งให้ CCH อัตโนมัติ: ทุกครั้งที่ออกคูปอง/ขออนุมัติ · ทันทีเมื่อสาขาเกินโควต้าหรือเขตเกิน ${Math.round(CFG.areaAlertPct * 100)}% · สรุปประจำวัน 22:00 น.</div></div>
        </div>
      </div></div>`;
    document.getElementById("fb").onchange = (e) => { ui.brandF = e.target.value; render(); };
    const fq = document.getElementById("fq"); fq.oninput = () => { ui.q = fq.value; clearTimeout(viewCch.t); viewCch.t = setTimeout(() => { render(); const f = document.getElementById("fq"); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }, 250); };
    $app.querySelectorAll("th[data-s]").forEach((th) => (th.onclick = () => { ui.sort = th.dataset.s; render(); }));
    document.getElementById("daily").onclick = () => { dailySummary(); toast("ส่งสรุปประจำวันเข้ากล่องแจ้งเตือนของทีม CCH แล้ว"); render(); };
    document.getElementById("csv").onclick = () => {
      const head = ["brand", "store_code", "branch", "area_manager", "coupons_issued", "quota_times", "usage_pct", "redeemed", "discount_actual_thb", "budget_thb", "status"];
      const lines = all.map((r) => [brandName(r.b.brand), r.b.code, r.b.name, r.am ? r.am.name : "", r.u.times, r.u.quota, pct(r.u.times, r.u.quota), r.u.redeemed, Math.round(r.u.actual), r.b.budget, r.u.times > r.u.quota ? "over" : r.u.times / r.u.quota >= CFG.areaAlertPct ? "near" : "ok"]);
      const csv = "﻿" + [head, ...lines].map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
      navigator.clipboard.writeText(csv.slice(1)).then(() => toast("คัดลอกข้อมูล CSV แล้ว วางใน Excel ได้เลย"), () => toast("คัดลอกไม่สำเร็จ"));
    };
  }

  // ---------- กล่องแจ้งเตือน (จำลองอีเมล / มือถือ) ----------
  function viewInbox() {
    const f = ui.inboxF;
    const list = S.notes.filter((n) => f === "all" || n.to.role === f || n.ch === f);
    const roles = ["all", "ผู้จัดการเขต", "ผู้จัดการสาขา", "ทีม CCH", "mobile"];
    const label = { all: "ทั้งหมด", mobile: "เฉพาะมือถือ" };
    $app.innerHTML = `<div class="wrap" style="max-width:720px">
      <h2>กล่องแจ้งเตือน (จำลองอีเมล + มือถือ)</h2>
      <div class="toolbar">${roles.map((r) => `<button class="chip ${f === r ? "on" : ""}" style="padding:6px 12px" data-f="${r}">${label[r] || r}</button>`).join("")}</div>
      ${list.map((n) => `<div class="msg"><div class="meta"><span class="pill ${n.ch === "mobile" ? "amber" : "grey"}">${n.ch === "mobile" ? "📱 มือถือ" : "✉ อีเมล"}</span><span>ถึง: <b>${esc(n.to.role)}</b> ${esc(n.to.name)} &lt;${esc(n.to.email)}&gt;</span><span>${fmtDT(n.at)}</span></div>
        <div class="subj">${esc(n.subject)}</div><pre>${esc(n.ch === "mobile" ? n.body.split("\n").slice(0, 3).join("\n") : n.body)}</pre>
        ${n.link ? `<a class="act" href="${n.link}">${n.kind === "request" && n.to.role === "ผู้จัดการเขต" ? "เปิดเพื่ออนุมัติ" : "เปิดในระบบ"}</a>` : ""}</div>`).join("") || '<div class="card small">ยังไม่มีข้อความ — ลองออกคูปองหรือขออนุมัติจากหน้าผู้จัดการสาขา</div>'}
    </div>`;
    $app.querySelectorAll("[data-f]").forEach((el) => (el.onclick = () => { ui.inboxF = el.dataset.f; render(); }));
  }

  // ---------- router ----------
  let lastSig = "";
  function render() {
    const { parts, q } = route();
    const p = parts[0] || "branch";
    if (q.get("b") && BR[q.get("b")]) { ui.branch = q.get("b"); LS.setItem("wb.branch", ui.branch); }
    if (q.get("m") && AMS.find((m) => m.id === q.get("m"))) { ui.am = q.get("m"); LS.setItem("wb.am", ui.am); }
    if (p === "approve") { viewArea(parts[1]); demobar("area"); }
    else if (p === "area") { viewArea(); demobar("area"); }
    else if (p === "cch") { viewCch(); demobar("cch"); }
    else if (p === "pos") { viewPos(); demobar("pos"); }
    else if (p === "inbox") { viewInbox(); demobar("inbox"); }
    else { viewBranch(); demobar("branch"); }
    lastSig = sig();
  }
  const sig = () => S.requests.map((r) => r.id + r.status + (r.ack ? 1 : 0)).join("|") + S.coupons.length;
  window.addEventListener("hashchange", () => { window.scrollTo(0, 0); render(); });
  // สาขาที่รออนุมัติ: ตรวจสถานะทุก 2 วินาที (ระบบจริงใช้ realtime/websocket)
  setInterval(() => { const fresh = load(); if (JSON.stringify(fresh.requests) !== JSON.stringify(S.requests) || fresh.coupons.length !== S.coupons.length) { S = fresh; if (sig() !== lastSig && !document.activeElement.matches("input")) { render(); window.scrollTo(0, 0); } } }, 2000);

  save();
  render();
})();
