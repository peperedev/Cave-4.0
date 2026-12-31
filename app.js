const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

let wines = [];
let busy = false;
let stream = null;
let torch = false;

const say = (t) => { $("msg").textContent = t; };

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js?v=6").catch(() => {});
  });
}

const getApiKey = () => {
  try { return (localStorage.getItem("gemini_api_key") || "").trim(); } catch (_) { return ""; }
};
const setApiKey = (k) => {
  try {
    const v = (k || "").trim();
    if (v) localStorage.setItem("gemini_api_key", v);
    else localStorage.removeItem("gemini_api_key");
  } catch (_) {}
};

const loadCave = () => {
  try { wines = JSON.parse(localStorage.getItem("cave") || "[]"); } catch (_) { wines = []; }
  drawCave();
};
const saveCave = () => {
  localStorage.setItem("cave", JSON.stringify(wines));
  drawCave();
};

$("cfgBtn").onclick = () => {
  $("apiKeyInput").value = getApiKey();
  $("cfgDlg").showModal();
};
$("cfgCancel").onclick = () => $("cfgDlg").close();
$("cfgSave").onclick = () => {
  setApiKey($("apiKeyInput").value);
  $("cfgDlg").close();
  say(getApiKey() ? "Cle API Gemini enregistree." : "Cle API Gemini effacee.");
};

async function shrink(file, maxDim) {
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function parseJsonLoose(raw) {
  const clean = String(raw || "").replace(/```json|```/gi, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Reponse JSON invalide");
  return JSON.parse(clean.slice(start, end + 1));
}

async function callGeminiOnce(apiKey, model, prompt, blob, useSearch) {
  const parts = [{ text: prompt }];
  if (blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    parts.push({ inline_data: { mime_type: blob.type || "image/jpeg", data: btoa(bin) } });
  }
  const body = { contents: [{ parts }] };
  if (useSearch) body.tools = [{ google_search: {} }];

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = (errJson && errJson.error && errJson.error.message) || "";
    } catch (_) {}
    const err = new Error(`${model} HTTP ${resp.status}${detail ? " - " + detail : ""}`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  const cand = data.candidates && data.candidates[0];
  const text = ((cand && cand.content && cand.content.parts) || []).map((p) => p.text || "").join("");
  const chunks = (cand && cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [];
  const sources = chunks.map((c) => c.web).filter(Boolean).map((w) => ({ url: w.uri, title: w.title || w.uri }));
  return { text, sources, usedWeb: useSearch };
}

async function callGemini(prompt, blob) {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error("NO_KEY");

  const attempts = [
    ["gemini-3.5-flash-lite", false],
    ["gemini-3.8-flash", false],
    ["gemini-3.5-flash-lite", true],
    ["gemini-3.8-flash", true]
  ];
  let lastError = null;
  for (const [model, useSearch] of attempts) {
    try {
      return await callGeminiOnce(apiKey, model, prompt, blob, useSearch);
    } catch (e) {
      lastError = e;
      if (e && (e.status === 400 || e.status === 401 || e.status === 403) && !useSearch) {
        break;
      }
    }
  }
  throw lastError || new Error("API Gemini indisponible");
}

async function searchWine(file, queryText, prevMeta, targetBox) {
  if (busy) return;
  busy = true;
  $("go").disabled = true;
  if (!prevMeta) $("res").replaceChildren();

  try {
    let blob = null;
    let thumb = "";
    if (file) {
      const big = await shrink(file, 1200);
      blob = await new Promise((resolve) => big.toBlob(resolve, "image/jpeg", 0.85));
      thumb = (await shrink(file, 120)).toDataURL("image/jpeg", 0.65);
    }

    const prompt = `Tu es sommelier. ${file ? "Identifie le vin sur la photo." : "Identifie ce vin : " + queryText}
Donne son prix moyen, sa période de consommation pour ce millésime, ses accords, son profil et toutes les notes disponibles (Vivino, La RVF, Guide Hachette, Bettane+Desseauve, Parker/Wine Advocate, etc.).
Règle pour notes_millesimes :
- Liste les notes trouvées (ramenées sur 5) avec la source.
- Si rien n'est trouvé pour ce millésime exact, mets "notes_annees_proches": true et donne jusqu'à 3 années proches avec note et court avis.
- N'invente jamais une note. Si rien n'est trouvé, laisse [].
Réponds uniquement en JSON valide, en français :
{"trouve":true,"nom":"","producteur":"","millesime":2020,"region":"","couleur":"","prix_moyen":"environ 15 € (75 cl)","boire_de":2024,"boire_a":2030,"apogee_de":2026,"apogee_a":2028,"garde_detail":"une phrase courte","profil":{"corps":3,"tanins":3,"acidite":3,"sucre":1},"notes_annees_proches":false,"notes_millesimes":[{"annee":2019,"note_sur_5":4.1,"source":"Vivino / Guide Hachette","avis":"court avis"}],"points_forts":["2 mots"],"points_faibles":["2 mots"],"accords":[""],"note":"résumé des sources","avis":"résumé court","certitude":"haute|moyenne|faible"}
Si non reconnu : {"trouve":false}`;

    say("Recherche en cours...");
    const result = await callGemini(prompt, blob);
    const wine = parseJsonLoose(result.text);
    if (!wine.trouve) {
      say("Bouteille non reconnue. Essayez avec le nom complet.");
      return;
    }

    wine.thumb = thumb;
    wine.web = result.usedWeb;
    wine.sources = (result.sources || []).filter((s) => /^https?:/.test(s.url)).slice(0, 4);
    if (prevMeta) {
      wine.id = prevMeta.id;
      wine.qte = prevMeta.qte;
      wine.memo = prevMeta.memo;
      if (prevMeta.thumb) wine.thumb = prevMeta.thumb;
      if (prevMeta.year) wine.millesime = prevMeta.year;
    }

    say("Fiche prete. Verifiez et ajoutez a votre cave.");
    renderSheet(targetBox || $("res"), wine);
  } catch (e) {
    const msg = (e && e.message) || String(e) || "erreur inconnue";
    if (msg === "NO_KEY") {
      say("Ajoutez votre cle API Gemini via le bouton API.");
    } else {
      say(`La recherche a echoue (${msg}).`);
    }
  } finally {
    busy = false;
    $("go").disabled = false;
  }
}

function curve(a, p, q, b, y) {
  const lo = Math.min(a, y) - 1, hi = Math.max(b, y) + 1;
  const x = (v) => Math.round(10 + ((v - lo) / (hi - lo)) * 300);
  const n = Math.min(270, Math.max(50, x(y)));
  const box = el("div");
  box.innerHTML = `<svg viewBox="0 0 320 150" role="img" aria-label="Courbe d'évolution du vin" style="width:100%;font-size:12px;fill:currentColor">
  <rect x="${x(p)}" y="25" width="${Math.max(3, x(q) - x(p))}" height="100" style="fill:var(--gold);opacity:.3"/>
  <path d="M10 120 C${x(a)} 110 ${x(a)} 40 ${x(p)} 35 L${x(q)} 35 C${x(b)} 40 ${x(b)} 100 310 118" style="fill:none;stroke:var(--wine);stroke-width:4;stroke-linecap:round"/>
  <line x1="${x(y)}" x2="${x(y)}" y1="22" y2="125" style="stroke:currentColor;stroke-width:2;stroke-dasharray:4 3"/>
  <text x="${n}" y="14" text-anchor="middle">Aujourd'hui (${y})</text>
  <text x="${x(a)}" y="142" text-anchor="middle">${a}</text><text x="${x(b)}" y="142" text-anchor="middle">${b}</text></svg>`;
  return box;
}

function renderSheet(box, w) {
  const card = el("article", null, "label");
  card.append(el("h2", w.nom || "Vin"));
  card.append(el("p", [w.producteur, w.millesime, w.region, w.couleur].filter(Boolean).join(", "), "mute"));
  card.append(el("div", w.prix_moyen || "Prix non renseigné", "price"));
  if (w.avis) card.append(el("p", w.avis));

  // --- Quand le boire + courbe de garde ---
  const a = +w.boire_de, b = +w.boire_a, y = new Date().getFullYear();
  card.append(el("h3", "Quand le boire"));
  if (a && b) {
    const p = +w.apogee_de || Math.round(a + (b - a) / 3);
    const q = +w.apogee_a || Math.round(b - (b - a) / 3);
    card.append(el("p", y < a ? "🌱 Jeune : à garder encore" : y > b ? "🍂 Apogée probablement passée" : y >= p && y <= q ? "🏆 À son apogée" : "🍷 À maturité"));
    card.append(curve(a, p, q, b, y));
    card.append(el("p", `À boire : ${a}–${b}. Apogée : ${p}–${q}.`));
    if (w.garde_detail) card.append(el("p", w.garde_detail, "mute"));
  } else {
    card.append(el("p", "Période de garde inconnue.", "mute"));
  }

  // --- Jauges de profil ---
  const makeGauge = (name, v) => {
    v = +v;
    if (!(v >= 1 && v <= 5)) return null;
    const g = el("div", null, "gauge");
    const t = el("div"), f = el("i");
    f.style.width = (v * 20) + "%";
    t.append(f);
    g.append(el("span", name), t, el("span", String(v).replace(".", ",") + "/5"));
    return g;
  };
  if (w.profil) {
    card.append(el("h3", "Profil"));
    ["Corps", "Tanins", "Acidité", "Sucre"].forEach((lbl) => {
      const key = lbl.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const g = makeGauge(lbl, w.profil[key]);
      if (g) card.append(g);
    });
  }

  // --- Accords ---
  const chips = el("div", null, "chips");
  (w.accords || []).slice(0, 4).forEach((acc) => chips.append(el("span", acc)));
  if (chips.childNodes.length) card.append(el("h3", "Accords"), chips);

  // --- Notations multi-sources ---
  const notes = (Array.isArray(w.notes_millesimes) ? w.notes_millesimes : [])
    .filter((n) => n && +n.annee && +n.note_sur_5 >= 1 && +n.note_sur_5 <= 5)
    .sort((m, n) => n.annee - m.annee);
  if (notes.length) {
    card.append(el("h3", w.notes_annees_proches ? "Notes (années proches)" : "Notes (sites & guides)"));
    notes.forEach((n) => {
      const item = el("div", null, "note-item");
      const g = makeGauge(String(+n.annee), n.note_sur_5);
      if (g) item.append(g);
      const meta = [n.source, n.avis].filter(Boolean).join(" — ");
      if (meta) item.append(el("p", meta));
      card.append(item);
    });
    if (w.note) card.append(el("p", w.note, "mute"));
  }

  // --- Quantité & mémo personnel ---
  const qty = el("input");
  qty.type = "number"; qty.min = 0; qty.value = w.qte ?? 1;
  const memo = el("textarea");
  memo.placeholder = "Notes de dégustation, casier..."; memo.value = w.memo || "";

  const saveBtn = el("button", w.id ? "Enregistrer" : "Ajouter à ma cave", "on");
  const status = el("p", null, "mute");
  saveBtn.onclick = () => {
    const id = w.id || "w_" + Date.now();
    const record = { ...w, id, qte: Math.max(0, Number(qty.value) || 0), memo: memo.value };
    const idx = wines.findIndex((item) => item.id === id);
    if (idx >= 0) wines[idx] = record;
    else wines.push(record);
    w.id = id;
    saveCave();
    status.textContent = "Enregistré dans votre cave.";
  };

  const row = el("div", null, "row");
  row.append(saveBtn);
  card.append(el("h3", "Quantité"), qty, el("h3", "Mes notes"), memo, row, status);
  box.replaceChildren(card);
}


function drawCave() {
  const filter = ($("filter").value || "").toLowerCase();
  const filtered = wines.filter((w) =>
    [w.nom, w.producteur, w.region, w.millesime, w.couleur].join(" ").toLowerCase().includes(filter)
  );
  const totalBottles = wines.reduce((sum, w) => sum + (Number(w.qte) || 0), 0);
  $("total").textContent = wines.length
    ? `${totalBottles} bouteilles, ${wines.length} references`
    : "Votre cave est vide.";

  $("list").replaceChildren(...filtered.map((w) => {
    const btn = el("button", null, "wine");
    if (w.thumb && w.thumb.startsWith("data:image/")) {
      const img = el("img");
      img.src = w.thumb;
      img.alt = "";
      btn.append(img);
    }
    btn.append(el("span", `${w.nom || "Vin"} ${w.millesime || ""} (x${w.qte || 0})`));
    btn.onclick = () => renderSheet($("detail"), w);
    return btn;
  }));
}

function stopCam() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $("live").hidden = true;
}

$("shoot").onclick = async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
    $("video").srcObject = stream;
    $("live").hidden = false;
    await $("video").play();
    torch = false;
    $("flash").hidden = false;
  } catch (_) {
    stopCam();
    say("Camera indisponible. Utilisez Importer une image ou la recherche texte.");
  }
};
$("stop").onclick = stopCam;
$("flash").onclick = async () => {
  if (!stream) return;
  try {
    const track = stream.getVideoTracks()[0];
    await track.applyConstraints({ advanced: [{ torch: !torch }] });
    torch = !torch;
  } catch (_) {}
};
$("snap").onclick = () => {
  const video = $("video");
  if (!video.videoWidth) return;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  stopCam();
  canvas.toBlob((blob) => searchWine(blob), "image/jpeg", 0.9);
};

$("fileInput").onchange = (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (file) searchWine(file);
};

const runText = () => {
  const text = $("q").value.trim();
  if (text) searchWine(null, text);
};
$("go").onclick = runText;
$("q").onkeydown = (e) => { if (e.key === "Enter") runText(); };
$("filter").oninput = drawCave;

const switchTab = (isCave) => {
  $("scan").hidden = isCave;
  $("cave").hidden = !isCave;
  $("tC").className = isCave ? "on" : "";
  $("tS").className = isCave ? "" : "on";
};
$("tS").onclick = () => switchTab(false);
$("tC").onclick = () => switchTab(true);

if (!getApiKey()) {
  say("Ajoutez votre cle API Gemini via le bouton API.");
}
loadCave();
