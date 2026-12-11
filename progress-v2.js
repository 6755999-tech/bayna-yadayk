/* Local progress only: no account, tracking or network calls. */
const backupKeys = ["arabic-tom1-practice-v1", "arabic-tom2-practice-v1"];
const backupFormat = "bayna-yadayk-progress";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const bounded = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const progressModes = ["cards", "learn", "review", "test", "match", "blitz", "blocks", "crystals", "homework"];
let progressNotice = "";

function cleanBackupState(raw) {
  if (!isObject(raw) || !isObject(raw.chapters) || !bounded(raw.lastChapter, 0, 16)) throw Error("Неверные данные тома.");
  const clean = { lastChapter: raw.lastChapter, chapters: {} };
  const idOk = (id) => typeof id === "string" && id.length > 0 && id.length <= 100;
  const ids = (list) => {
    if (!Array.isArray(list) || list.length > 1500 || !list.every(idOk)) throw Error("Неверный список карточек.");
    return [...new Set(list)];
  };
  if (raw.position !== undefined) {
    const p = raw.position;
    if (!isObject(p) || !bounded(p.chapter, 1, 16) || !progressModes.includes(p.mode) ||
        (p.mode === "homework" && !bounded(p.lesson, 1, 6))) throw Error("Неверная закладка.");
    clean.position = { chapter: p.chapter, mode: p.mode, ...(p.mode === "homework" ? { lesson: p.lesson } : {}) };
  }
  for (const [chapter, e] of Object.entries(raw.chapters)) {
    if (!/^(?:[1-9]|1[0-6])$/.test(chapter) || !isObject(e)) throw Error("Неверный номер главы.");
    const known = ids(e.known ?? []), review = ids(e.review ?? []);
    const entry = { known, review: review.filter((id) => !known.includes(id)), results: {} };
    if (e.seen !== undefined) entry.seen = ids(e.seen);
    if (idOk(e.card)) entry.card = e.card;
    if (e.read !== undefined) {
      if (!Array.isArray(e.read) || e.read.length > 6 || !e.read.every((n) => bounded(n, 1, 6))) throw Error("Неверный список уроков.");
      entry.read = [...new Set(e.read)];
    }
    const test = e.results?.test;
    if (bounded(test?.total, 1, 1500) && bounded(test.score, 0, test.total)) entry.results.test = { score: test.score, total: test.total };
    clean.chapters[chapter] = entry;
  }
  return clean;
}

function rememberPosition() {
  if (!route.chapter || (!route.mode && route.page !== "homework")) return;
  const state = readProgress();
  const next = { chapter: route.chapter.number, mode: route.mode || "homework" };
  if (next.mode === "homework") next.lesson = route.lesson;
  if (JSON.stringify(state.position) !== JSON.stringify(next)) {
    state.position = next;
    storeProgress(state);
  }
}

function resumeProgress(state = readProgress()) {
  const pos = state.position;
  if (!bounded(pos?.chapter, 1, 16) || !progressModes.includes(pos.mode)) return "";
  const chapter = chapters[pos.chapter - 1];
  if (pos.mode === "homework" && bounded(pos.lesson, 1, 6)) {
    return chapterHref(chapter, "homework/" + pos.lesson);
  }
  return chapterHref(chapter, pos.mode === "homework" ? "" : pos.mode);
}

function rememberCard(seen = false) {
  if (route.mode !== "cards" || !run || run.done) return;
  const state = readProgress(), chapter = route.chapter;
  const id = run.deck[run.index].id, old = forChapter(chapter, state);
  if (old.card === id && (!seen || old.seen.includes(id))) return;
  state.chapters[chapter.number] = { ...old, card: id, seen: seen ? [...new Set([...old.seen, id])] : old.seen };
  storeProgress(state);
}

function toggleReadLesson() {
  const state = readProgress(), chapter = route.chapter, lesson = route.lesson;
  const entry = forChapter(chapter, state);
  state.chapters[chapter.number] = { ...entry, read: entry.read.includes(lesson)
    ? entry.read.filter((n) => n !== lesson) : [...entry.read, lesson].sort((a,b) => a-b) };
  storeProgress(state);
  render();
  app.querySelector('[data-action="read-lesson"]')?.focus({ preventScroll: true });
}

function progressTools() {
  return `<section class="surface progress-summary" aria-label="Перенос прогресса">
      <h2>Копия прогресса</h2>
      <p>Один файл для обоих томов. Скачайте его перед сменой телефона или очисткой данных браузера. Без регистрации, ничего не отправляется на сервер.</p>
      <div class="btn-row">
        <button type="button" class="btn" data-action="export-progress">Скачать прогресс</button>
        <button type="button" class="btn btn-outline" data-action="import-progress">Загрузить из файла</button>
        <input type="file" accept=".json,application/json" id="backup-file" hidden>
      </div>
      <p class="inline-status" role="status" id="backup-status">${escape(progressNotice)}</p>
    </section>`;
}

function showProgressNotice(message) {
  progressNotice = message;
  const notice = document.getElementById("backup-status");
  if (notice) notice.textContent = message;
}

function exportProgress() {
  try {
    const volumes = {};
    for (const [i, key] of backupKeys.entries()) {
      let state;
      if (key === STORAGE_KEY) state = readProgress();
      else {
        try { state = JSON.parse(localStorage.getItem(key)); } catch {}
      }
      if (state && (state.lastChapter || Object.keys(state.chapters ?? {}).length)) volumes[i + 1] = cleanBackupState(state);
    }
    if (!Object.keys(volumes).length) return showProgressNotice("Пока нечего сохранять. Начните любую главу.");
    const file = new Blob([JSON.stringify({ format: backupFormat, version: 1, volumes })], { type: "application/json" });
    const url = URL.createObjectURL(file), link = document.createElement("a");
    link.href = url;
    link.download = `bayna-progress-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showProgressNotice("Сохраните файл, чтобы перенести прогресс в другой браузер.");
  } catch {
    showProgressNotice("Не удалось создать файл. Проверьте, доступны ли данные в этом браузере.");
  }
}

async function importProgress(file) {
  let volumes;
  try {
    if (file.size > 2_000_000) throw Error();
    const backup = JSON.parse(await file.text());
    if (backup?.format !== backupFormat || backup.version !== 1 || !isObject(backup.volumes)) throw Error();
    volumes = Object.entries(backup.volumes).map(([number, data]) => {
      if (!["1", "2"].includes(number)) throw Error();
      return [number, cleanBackupState(data)];
    });
    if (!volumes.length) throw Error();
  } catch {
    return showProgressNotice("Не удалось прочитать файл. Выберите копию прогресса, скачанную из тренажёра.");
  }
  if (!confirm(`Заменить прогресс в этом браузере из файла? Том(а): ${volumes.map(([n]) => n).join(", ")}. Если здесь есть нужные результаты, сначала скачайте их копию.`)) return;
  const changes = [];
  try {
    for (const [number, state] of volumes) {
      const key = backupKeys[Number(number) - 1];
      changes.push([key, localStorage.getItem(key)]);
      localStorage.setItem(key, JSON.stringify(state));
    }
  } catch {
    for (const [key, previous] of changes.reverse()) {
      try { previous === null ? localStorage.removeItem(key) : localStorage.setItem(key, previous); } catch {}
    }
    return showProgressNotice("Браузер не разрешил сохранить данные. Попробуйте обычную, не приватную вкладку.");
  }
  storageFailed = false;
  readProgress();
  showProgressNotice("Прогресс восстановлен. Можно продолжать занятия.");
  if (route.page === "progress") render();
}
