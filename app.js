(function (root) {
  "use strict";

  const STORAGE_KEY = "pipe-connect-game-state-v2";
  const LEVELS_PER_PAGE = 20;
  const HARD_CHAPTER_SIZE = 100;
  const PIPE_NAMES = {
    I: "直管",
    L: "弯管",
    T: "三通",
    X: "十字管",
  };
  const PIPE_PATHS = {
    I: "M50 0 L50 100",
    L: "M50 0 L50 50 L100 50",
    T: "M50 0 L50 100 M50 50 L100 50",
    X: "M50 0 L50 100 M0 50 L100 50",
  };
  const DIRECTION_NAMES = {
    1: "up",
    2: "right",
    4: "down",
    8: "left",
  };

  function normalizeMode(api, mode) {
    return api.DIFFICULTIES[mode] ? mode : "easy";
  }

  function clampLevel(api, mode, levelNumber) {
    const config = api.DIFFICULTIES[normalizeMode(api, mode)];
    const level = Math.max(1, Number(levelNumber) || 1);
    return Math.min(config.totalLevels, level);
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function loadState(api) {
    const defaults = {
      lastMode: "easy",
      progress: { easy: 1, hard: 1 },
      bestSteps: {},
      soundEnabled: true,
    };
    try {
      const legacyRaw = root.localStorage && root.localStorage.getItem("pipe-connect-game-state-v1");
      const raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : legacyRaw ? JSON.parse(legacyRaw) : {};
      const lastMode = normalizeMode(api, parsed.lastMode || parsed.difficulty);
      const progress = { ...defaults.progress, ...(parsed.progress || {}) };
      if (parsed.currentLevel && parsed.difficulty) {
        const oldMode = normalizeMode(api, parsed.difficulty);
        progress[oldMode] = Math.max(Number(progress[oldMode]) || 1, Number(parsed.currentLevel) || 1);
      }
      return {
        ...defaults,
        ...parsed,
        lastMode,
        progress: {
          easy: clampLevel(api, "easy", progress.easy),
          hard: clampLevel(api, "hard", progress.hard),
        },
        bestSteps: parsed.bestSteps && typeof parsed.bestSteps === "object" ? parsed.bestSteps : {},
        soundEnabled: parsed.soundEnabled !== false,
      };
    } catch (error) {
      return defaults;
    }
  }

  function saveState(state) {
    try {
      if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      return false;
    }
    return true;
  }

  function prefersReducedMotion() {
    return Boolean(root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  class PipeConnectApp {
    constructor(api) {
      this.api = api;
      this.state = loadState(api);
      this.currentMode = this.state.lastMode;
      this.selectedMode = this.state.lastMode;
      this.levelPage = 1;
      this.level = null;
      this.steps = 0;
      this.hintsRemaining = 1;
      this.usedHint = false;
      this.locked = false;
      this.audioContext = null;
      this.cellButtons = new Map();
      this.flowTimers = [];
      this.levelPageAnimating = false;
      this.levelPageAnimationTimer = 0;
      root.PipeConnectAppInstance = this;
      this.elements = {
        startScreen: document.getElementById("startScreen"),
        levelScreen: document.getElementById("levelScreen"),
        chapterScreen: document.getElementById("chapterScreen"),
        gameScreen: document.getElementById("gameScreen"),
        easyModeButton: document.getElementById("easyModeButton"),
        hardModeButton: document.getElementById("hardModeButton"),
        levelBackButton: document.getElementById("levelBackButton"),
        chapterButton: document.getElementById("chapterButton"),
        chapterBackButton: document.getElementById("chapterBackButton"),
        chapterModeText: document.getElementById("chapterModeText"),
        chapterProgressText: document.getElementById("chapterProgressText"),
        chapterGrid: document.getElementById("chapterGrid"),
        levelModeText: document.getElementById("levelModeText"),
        levelSelectTitle: document.getElementById("levelSelectTitle"),
        levelProgressText: document.getElementById("levelProgressText"),
        levelGrid: document.getElementById("levelGrid"),
        prevPageButton: document.getElementById("prevPageButton"),
        nextPageButton: document.getElementById("nextPageButton"),
        currentProgressButton: document.getElementById("currentProgressButton"),
        gameModeText: document.getElementById("gameModeText"),
        menuButton: document.getElementById("menuButton"),
        levelText: document.getElementById("levelText"),
        stepsText: document.getElementById("stepsText"),
        bestText: document.getElementById("bestText"),
        hintsText: document.getElementById("hintsText"),
        hintButton: document.getElementById("hintButton"),
        resetButton: document.getElementById("resetButton"),
        board: document.getElementById("board"),
        messageText: document.getElementById("messageText"),
        modal: document.getElementById("modal"),
        modalTitle: document.getElementById("modalTitle"),
        modalBody: document.getElementById("modalBody"),
        modalActions: document.getElementById("modalActions"),
        modalCloseButton: document.getElementById("modalCloseButton"),
      };
      this.bindEvents();
      this.updateModeCards();
    }

    bindEvents() {
      this.elements.easyModeButton.addEventListener("click", () => this.showLevelSelect("easy"));
      this.elements.hardModeButton.addEventListener("click", () => this.showLevelSelect("hard"));
      this.elements.levelBackButton.addEventListener("click", () => this.showStartScreen("back"));
      this.elements.chapterButton.addEventListener("click", () => this.showChapterSelect("back"));
      this.elements.chapterBackButton.addEventListener("click", () => this.showLevelSelect("hard", "forward"));
      this.elements.prevPageButton.addEventListener("click", () => this.changeLevelPage(-1));
      this.elements.nextPageButton.addEventListener("click", () => this.changeLevelPage(1));
      this.elements.currentProgressButton.addEventListener("click", () => this.goToCurrentProgress());
      this.elements.menuButton.addEventListener("click", () => this.openMenu());
      this.elements.hintButton.addEventListener("click", () => this.useHint());
      this.elements.resetButton.addEventListener("click", () => this.resetLevel());
      this.elements.modalCloseButton.addEventListener("click", () => this.closeModal());
      this.elements.modal.addEventListener("click", (event) => {
        if (event.target === this.elements.modal) this.closeModal();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !this.elements.modal.hidden) this.closeModal();
      });
      this.bindLevelSwipe();
    }

    bindLevelSwipe() {
      let startX = 0;
      let startY = 0;
      this.elements.levelScreen.addEventListener("touchstart", (event) => {
        if (event.touches.length !== 1) return;
        startX = event.touches[0].clientX;
        startY = event.touches[0].clientY;
      }, { passive: true });
      this.elements.levelScreen.addEventListener("touchend", (event) => {
        if (!startX || !event.changedTouches.length) return;
        const endX = event.changedTouches[0].clientX;
        const endY = event.changedTouches[0].clientY;
        const deltaX = endX - startX;
        const deltaY = endY - startY;
        startX = 0;
        startY = 0;
        if (Math.abs(deltaX) < 54 || Math.abs(deltaX) < Math.abs(deltaY) * 1.2) return;
        this.changeLevelPage(deltaX < 0 ? 1 : -1);
      }, { passive: true });
    }

    showScreen(screenName, direction = "forward") {
      this.elements.startScreen.hidden = screenName !== "start";
      this.elements.levelScreen.hidden = screenName !== "levels";
      this.elements.chapterScreen.hidden = screenName !== "chapters";
      this.elements.gameScreen.hidden = screenName !== "game";
      const screen = {
        start: this.elements.startScreen,
        levels: this.elements.levelScreen,
        chapters: this.elements.chapterScreen,
        game: this.elements.gameScreen,
      }[screenName];
      this.animateScreen(screen, direction);
    }

    animateScreen(screen, direction) {
      if (!screen || prefersReducedMotion()) return;
      screen.classList.remove("is-screen-enter-forward", "is-screen-enter-back");
      void screen.offsetWidth;
      screen.classList.add(direction === "back" ? "is-screen-enter-back" : "is-screen-enter-forward");
      root.setTimeout(() => screen.classList.remove("is-screen-enter-forward", "is-screen-enter-back"), 280);
    }

    handleAndroidBack() {
      if (!this.elements.modal.hidden) {
        this.closeModal();
        return true;
      }
      if (!this.elements.gameScreen.hidden) {
        this.goToLevels("back");
        return true;
      }
      if (!this.elements.levelScreen.hidden) {
        this.showStartScreen("back");
        return true;
      }
      if (!this.elements.chapterScreen.hidden) {
        this.showLevelSelect("hard", "forward");
        return true;
      }
      return false;
    }

    modeLabel(mode) {
      const config = this.api.DIFFICULTIES[normalizeMode(this.api, mode)];
      return `${config.label} · ${config.boardLabel}`;
    }

    bestKey(mode, levelNumber) {
      return `${normalizeMode(this.api, mode)}:${levelNumber}`;
    }

    unlockedLevel(mode) {
      return clampLevel(this.api, mode, this.state.progress[normalizeMode(this.api, mode)]);
    }

    chapterCount(mode) {
      const config = this.api.DIFFICULTIES[normalizeMode(this.api, mode)];
      return Math.ceil(config.totalLevels / HARD_CHAPTER_SIZE);
    }

    chapterForLevel(levelNumber) {
      return Math.ceil(levelNumber / HARD_CHAPTER_SIZE);
    }

    chapterRange(mode, chapterNumber) {
      const config = this.api.DIFFICULTIES[normalizeMode(this.api, mode)];
      const start = (chapterNumber - 1) * HARD_CHAPTER_SIZE + 1;
      const end = Math.min(config.totalLevels, chapterNumber * HARD_CHAPTER_SIZE);
      return { start, end };
    }

    updateModeCards() {
      const easyConfig = this.api.DIFFICULTIES.easy;
      const hardConfig = this.api.DIFFICULTIES.hard;
      this.elements.easyModeButton.querySelector("small").textContent = `${easyConfig.totalLevels}关 · 已解锁第${this.unlockedLevel("easy")}关`;
      this.elements.hardModeButton.querySelector("small").textContent = `${hardConfig.totalLevels}关 · 已解锁第${this.unlockedLevel("hard")}关`;
    }

    showStartScreen(direction = "back") {
      this.clearFlowTimers();
      this.closeModal();
      this.updateModeCards();
      this.showScreen("start", direction);
    }

    showLevelSelect(mode, direction = "forward") {
      this.selectedMode = normalizeMode(this.api, mode);
      this.levelPage = this.pageForLevel(this.selectedMode, this.unlockedLevel(this.selectedMode));
      this.state.lastMode = this.selectedMode;
      saveState(this.state);
      this.renderLevelGrid();
      this.showScreen("levels", direction);
    }

    showChapterSelect(direction = "back") {
      this.selectedMode = "hard";
      this.state.lastMode = "hard";
      saveState(this.state);
      this.renderChapterGrid();
      this.showScreen("chapters", direction);
    }

    goToCurrentProgress() {
      const nextPage = this.pageForLevel(this.selectedMode, this.unlockedLevel(this.selectedMode));
      const direction = nextPage >= this.levelPage ? "next" : "prev";
      this.levelPage = nextPage;
      this.renderLevelGrid(direction);
    }

    pageForLevel(mode, levelNumber) {
      const totalPages = Math.ceil(this.api.DIFFICULTIES[mode].totalLevels / LEVELS_PER_PAGE);
      const page = Math.ceil(clampLevel(this.api, mode, levelNumber) / LEVELS_PER_PAGE);
      return Math.min(totalPages, Math.max(1, page));
    }

    changeLevelPage(delta) {
      if (this.levelPageAnimating) return;
      const config = this.api.DIFFICULTIES[this.selectedMode];
      const totalPages = Math.ceil(config.totalLevels / LEVELS_PER_PAGE);
      const nextPage = Math.min(totalPages, Math.max(1, this.levelPage + delta));
      if (nextPage === this.levelPage) return;
      this.levelPage = nextPage;
      this.renderLevelGrid(delta > 0 ? "next" : "prev");
    }

    renderLevelGrid(pageMotion = "") {
      const mode = this.selectedMode;
      const config = this.api.DIFFICULTIES[mode];
      const unlocked = this.unlockedLevel(mode);
      const totalPages = Math.ceil(config.totalLevels / LEVELS_PER_PAGE);
      const startLevel = (this.levelPage - 1) * LEVELS_PER_PAGE + 1;
      const endLevel = Math.min(config.totalLevels, startLevel + LEVELS_PER_PAGE - 1);
      this.elements.levelModeText.textContent = this.modeLabel(mode);
      this.elements.levelSelectTitle.classList.toggle("is-range-title", mode === "hard");
      if (mode === "hard") {
        this.elements.levelSelectTitle.innerHTML = `<span>第${this.chapterForLevel(startLevel)}章</span><span>${startLevel}-${endLevel}</span>`;
      } else {
        this.elements.levelSelectTitle.textContent = "选择关卡";
      }
      this.elements.levelProgressText.textContent = `已解锁 ${unlocked}/${config.totalLevels} 关 · 可左右滑动切换关卡组。`;
      this.elements.levelGrid.className = `level-grid is-${mode}`;
      this.elements.levelGrid.innerHTML = "";
      this.elements.chapterButton.hidden = mode !== "hard";
      this.elements.prevPageButton.disabled = this.levelPage <= 1;
      this.elements.nextPageButton.disabled = this.levelPage >= totalPages;
      for (let levelNumber = startLevel; levelNumber <= endLevel; levelNumber += 1) {
        const button = createElement("button", "level-button", `${levelNumber}`);
        const locked = levelNumber > unlocked;
        const cleared = Boolean(this.state.bestSteps[this.bestKey(mode, levelNumber)]);
        button.type = "button";
        button.disabled = locked;
        button.classList.toggle("is-locked", locked);
        button.classList.toggle("is-cleared", cleared);
        button.classList.toggle("is-next", !locked && !cleared && levelNumber === unlocked);
        button.setAttribute("aria-label", locked ? `${levelNumber} 关，未解锁` : `${levelNumber} 关，点击开始`);
        if (!locked) button.addEventListener("click", () => this.loadLevel(mode, levelNumber));
        this.elements.levelGrid.appendChild(button);
      }
      this.animateLevelPage(pageMotion);
    }

    animateLevelPage(direction) {
      if (!direction || prefersReducedMotion()) return;
      const className = direction === "prev" ? "is-slide-prev" : "is-slide-next";
      root.clearTimeout(this.levelPageAnimationTimer);
      this.levelPageAnimating = true;
      this.elements.levelGrid.classList.remove("is-slide-next", "is-slide-prev");
      void this.elements.levelGrid.offsetWidth;
      this.elements.levelGrid.classList.add(className);
      this.levelPageAnimationTimer = root.setTimeout(() => {
        this.elements.levelGrid.classList.remove("is-slide-next", "is-slide-prev");
        this.levelPageAnimating = false;
      }, 190);
    }

    renderChapterGrid() {
      const mode = "hard";
      const config = this.api.DIFFICULTIES[mode];
      const unlocked = this.unlockedLevel(mode);
      const currentChapter = this.chapterForLevel(unlocked);
      const totalChapters = this.chapterCount(mode);
      this.elements.chapterModeText.textContent = this.modeLabel(mode);
      this.elements.chapterProgressText.textContent = `已解锁 ${unlocked}/${config.totalLevels} 关 · 每章 ${HARD_CHAPTER_SIZE} 关。`;
      this.elements.chapterGrid.innerHTML = "";
      for (let chapterNumber = 1; chapterNumber <= totalChapters; chapterNumber += 1) {
        const range = this.chapterRange(mode, chapterNumber);
        const button = createElement("button", "chapter-card");
        const locked = range.start > unlocked;
        button.type = "button";
        button.disabled = locked;
        button.classList.toggle("is-current", chapterNumber === currentChapter);
        button.classList.toggle("is-locked", locked);
        button.innerHTML = `<strong>第${chapterNumber}章</strong><span>${range.start}-${range.end}</span>`;
        button.setAttribute("aria-label", locked ? `第${chapterNumber}章，未解锁` : `第${chapterNumber}章，${range.start} 到 ${range.end} 关`);
        if (!locked) {
          button.addEventListener("click", () => {
            const targetLevel = unlocked >= range.start && unlocked <= range.end ? unlocked : range.start;
            this.levelPage = this.pageForLevel(mode, targetLevel);
            this.selectedMode = mode;
            this.renderLevelGrid();
            this.showScreen("levels", "forward");
          });
        }
        this.elements.chapterGrid.appendChild(button);
      }
    }

    loadLevel(mode, levelNumber) {
      const safeMode = normalizeMode(this.api, mode);
      const safeLevel = clampLevel(this.api, safeMode, levelNumber);
      if (safeLevel > this.unlockedLevel(safeMode)) return;
      this.clearFlowTimers();
      this.currentMode = safeMode;
      this.selectedMode = safeMode;
      this.state.lastMode = safeMode;
      saveState(this.state);
      this.level = this.api.generateLevel(safeLevel, safeMode);
      this.steps = 0;
      this.hintsRemaining = 1;
      this.usedHint = false;
      this.locked = false;
      this.renderBoard();
      this.syncStats();
      this.setMessage("点击管道，让入口和出口连成一条通路。");
      this.showScreen("game", "forward");
    }

    renderBoard() {
      this.cellButtons.clear();
      this.elements.board.innerHTML = "";
      this.elements.board.style.setProperty("--size", this.level.size);
      this.elements.board.dataset.size = `${this.level.size}`;
      this.level.cells.flat().forEach((pipe) => {
        const button = document.createElement("button");
        const key = `${pipe.row},${pipe.col}`;
        button.className = "pipe-cell";
        button.type = "button";
        button.setAttribute("role", "gridcell");
        button.setAttribute("aria-label", `${PIPE_NAMES[pipe.type]}，第 ${pipe.row + 1} 行第 ${pipe.col + 1} 列，点击顺时针旋转`);
        button.innerHTML = `
          <svg class="pipe-svg" viewBox="0 0 100 100" aria-hidden="true">
            <path class="pipe-stroke" d="${PIPE_PATHS[pipe.type]}"></path>
          </svg>
        `;
        if (pipe.isStart || pipe.isEnd) {
          const direction = DIRECTION_NAMES[pipe.isStart ? this.level.start.outside : this.level.end.outside];
          const tag = createElement("span", `cell-tag ${pipe.isStart ? "start" : "end"} ${direction}`, pipe.isStart ? "入" : "出");
          button.appendChild(tag);
        }
        button.addEventListener("click", () => this.rotatePipe(pipe.row, pipe.col));
        this.cellButtons.set(key, button);
        this.elements.board.appendChild(button);
        this.updatePipeButton(pipe);
      });
    }

    updatePipeButton(pipe) {
      const button = this.cellButtons.get(`${pipe.row},${pipe.col}`);
      if (button) button.style.setProperty("--rotation", `${(pipe.visualRotation ?? pipe.rotation) * 90}deg`);
    }

    syncStats() {
      const config = this.api.DIFFICULTIES[this.currentMode];
      const best = this.state.bestSteps[this.bestKey(this.currentMode, this.level.number)];
      this.elements.gameModeText.textContent = this.modeLabel(this.currentMode);
      this.elements.levelText.textContent = `${this.level.number}/${config.totalLevels}`;
      this.elements.stepsText.textContent = `${this.steps}`;
      this.elements.bestText.textContent = best ? `${best}` : "—";
      this.elements.hintsText.textContent = `${this.hintsRemaining}`;
      this.elements.hintButton.disabled = this.locked || this.hintsRemaining <= 0;
      this.elements.resetButton.disabled = this.locked;
    }

    rotatePipe(row, col) {
      if (this.locked) return;
      const pipe = this.level.cells[row][col];
      pipe.visualRotation = (pipe.visualRotation ?? pipe.rotation) + 1;
      pipe.rotation = (pipe.rotation + 1) % 4;
      this.steps += 1;
      this.updatePipeButton(pipe);
      this.popCell(row, col);
      this.playTone(420, 0.045, "square");
      this.clearFlow();
      this.syncStats();
      this.setMessage("很好，继续找通路。");
      root.setTimeout(() => this.checkWin(), 230);
    }

    popCell(row, col) {
      const button = this.cellButtons.get(`${row},${col}`);
      if (!button) return;
      button.classList.remove("is-popping");
      void button.offsetWidth;
      button.classList.add("is-popping");
      root.setTimeout(() => button.classList.remove("is-popping"), 170);
    }

    useHint() {
      if (this.locked || this.hintsRemaining <= 0) return;
      const wrongPipes = this.level.path
        .map((point) => this.level.cells[point.row][point.col])
        .filter((pipe) => this.api.bitsFor(pipe.type, pipe.rotation) !== pipe.targetBits);
      if (!wrongPipes.length) {
        this.setMessage("主要线路已经摆正了，再检查入口和出口附近。");
        this.checkWin();
        return;
      }
      const pipe = wrongPipes[Math.floor(Math.random() * wrongPipes.length)];
      pipe.rotation = pipe.targetRotation;
      pipe.visualRotation = pipe.targetRotation;
      this.hintsRemaining -= 1;
      this.usedHint = true;
      this.updatePipeButton(pipe);
      this.highlightCell(pipe.row, pipe.col);
      this.playTone(660, 0.08, "sine");
      this.clearFlow();
      this.syncStats();
      this.setMessage("提示已帮你摆正一个关键管道。");
      root.setTimeout(() => this.checkWin(), 260);
    }

    highlightCell(row, col) {
      const button = this.cellButtons.get(`${row},${col}`);
      if (!button) return;
      button.classList.add("is-hint");
      root.setTimeout(() => button.classList.remove("is-hint"), 1200);
    }

    resetLevel() {
      if (this.locked) return;
      this.level.cells.flat().forEach((pipe) => {
        pipe.rotation = pipe.initialRotation;
        pipe.visualRotation = pipe.initialRotation;
        this.updatePipeButton(pipe);
      });
      this.steps = 0;
      this.hintsRemaining = 1;
      this.usedHint = false;
      this.clearFlow();
      this.syncStats();
      this.playTone(260, 0.06, "triangle");
      this.setMessage("本关已重置，可以重新尝试。");
    }

    checkWin() {
      if (this.locked) return;
      const waterPath = this.api.findWaterPath(this.level);
      if (waterPath) this.finishLevel(waterPath);
    }

    finishLevel(waterPath) {
      this.locked = true;
      this.elements.hintButton.disabled = true;
      this.elements.resetButton.disabled = true;
      this.setMessage("水流接通了！");
      this.playTone(760, 0.12, "sine");
      this.animateWater(waterPath).then(() => this.showVictory());
    }

    animateWater(path) {
      this.clearFlow();
      const delay = Math.max(62, 145 - path.length * 3);
      return new Promise((resolve) => {
        path.forEach((point, index) => {
          const timer = root.setTimeout(() => {
            const button = this.cellButtons.get(`${point.row},${point.col}`);
            if (button) button.classList.add("is-flowed");
            if (index === path.length - 1) {
              this.playTone(980, 0.16, "sine");
              root.setTimeout(resolve, 260);
            }
          }, index * delay);
          this.flowTimers.push(timer);
        });
      });
    }

    clearFlow() {
      this.cellButtons.forEach((button) => button.classList.remove("is-flowed"));
    }

    clearFlowTimers() {
      this.flowTimers.forEach((timer) => root.clearTimeout(timer));
      this.flowTimers = [];
      this.clearFlow();
    }

    showVictory() {
      const completedLevel = this.level.number;
      const config = this.api.DIFFICULTIES[this.currentMode];
      const key = this.bestKey(this.currentMode, completedLevel);
      const previousBest = this.state.bestSteps[key];
      const isNewBest = !previousBest || this.steps < previousBest;
      if (isNewBest) this.state.bestSteps[key] = this.steps;
      if (completedLevel === this.unlockedLevel(this.currentMode) && completedLevel < config.totalLevels) {
        this.state.progress[this.currentMode] = completedLevel + 1;
      }
      saveState(this.state);

      const body = document.createDocumentFragment();
      body.appendChild(createElement("p", "", `${this.modeLabel(this.currentMode)} 第 ${completedLevel} 关完成，用了 ${this.steps} 步。`));
      body.appendChild(createElement("p", "", isNewBest ? "这是本关新的最佳步数！" : `本关最佳步数：${previousBest} 步。`));
      body.appendChild(createElement("p", "", this.usedHint ? "本关使用过提示。" : "本关没有使用提示。"));

      const actions = [];
      if (completedLevel < config.totalLevels) {
        actions.push({ label: "下一关", className: "primary-button", action: () => this.nextLevel() });
      } else {
        body.appendChild(createElement("p", "", "这个模式的关卡已经全部完成。"));
      }
      actions.push({ label: "返回关卡", className: "secondary-button", action: () => this.goToLevels() });
      actions.push({ label: "再玩本关", className: "secondary-button", action: () => this.replayLevel(completedLevel) });
      this.openModal("过关了", body, actions);
    }

    nextLevel() {
      this.closeModal();
      this.loadLevel(this.currentMode, this.level.number + 1);
    }

    replayLevel(levelNumber) {
      this.closeModal();
      this.loadLevel(this.currentMode, levelNumber);
    }

    goToLevels(direction = "back") {
      this.closeModal();
      this.selectedMode = this.currentMode;
      this.levelPage = this.pageForLevel(this.currentMode, this.level.number);
      this.renderLevelGrid();
      this.showScreen("levels", direction);
    }

    openMenu() {
      const body = createElement("div", "menu-grid");
      const soundRow = createElement("div", "toggle-row");
      const soundText = createElement("strong", "", "点击音效");
      const soundButton = createElement("button", "secondary-button", this.state.soundEnabled ? "已开启" : "已关闭");
      soundButton.type = "button";
      soundButton.addEventListener("click", () => {
        this.state.soundEnabled = !this.state.soundEnabled;
        soundButton.textContent = this.state.soundEnabled ? "已开启" : "已关闭";
        saveState(this.state);
        this.playTone(520, 0.08, "sine");
      });
      soundRow.append(soundText, soundButton);
      body.appendChild(createElement("p", "", `${this.modeLabel(this.currentMode)}，已解锁 ${this.unlockedLevel(this.currentMode)}/${this.api.DIFFICULTIES[this.currentMode].totalLevels} 关。`));
      body.appendChild(soundRow);

      this.openModal("菜单设置", body, [
        { label: "返回关卡", className: "primary-button", action: () => this.goToLevels("back") },
        { label: "回到主页", className: "secondary-button", action: () => this.showStartScreen("back") },
        { label: "清空本模式进度", className: "danger-button", action: () => this.resetModeProgress() },
      ]);
    }

    resetModeProgress() {
      Object.keys(this.state.bestSteps).forEach((key) => {
        if (key.startsWith(`${this.currentMode}:`)) delete this.state.bestSteps[key];
      });
      this.state.progress[this.currentMode] = 1;
      saveState(this.state);
      this.closeModal();
      this.selectedMode = this.currentMode;
      this.levelPage = 1;
      this.renderLevelGrid();
      this.showScreen("levels", "back");
    }

    openModal(title, bodyContent, actions) {
      this.elements.modalTitle.textContent = title;
      this.elements.modalBody.innerHTML = "";
      this.elements.modalActions.innerHTML = "";
      if (typeof bodyContent === "string") {
        this.elements.modalBody.textContent = bodyContent;
      } else {
        this.elements.modalBody.appendChild(bodyContent);
      }
      actions.forEach((action) => {
        const button = createElement("button", action.className, action.label);
        button.type = "button";
        button.addEventListener("click", action.action);
        this.elements.modalActions.appendChild(button);
      });
      this.elements.modal.hidden = false;
    }

    closeModal() {
      this.elements.modal.hidden = true;
    }

    setMessage(text) {
      this.elements.messageText.textContent = text;
    }

    playTone(frequency, duration, type) {
      if (!this.state.soundEnabled) return;
      try {
        const AudioContext = root.AudioContext || root.webkitAudioContext;
        if (!AudioContext) return;
        if (!this.audioContext) this.audioContext = new AudioContext();
        const oscillator = this.audioContext.createOscillator();
        const gain = this.audioContext.createGain();
        oscillator.type = type;
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, this.audioContext.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.045, this.audioContext.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, this.audioContext.currentTime + duration);
        oscillator.connect(gain);
        gain.connect(this.audioContext.destination);
        oscillator.start();
        oscillator.stop(this.audioContext.currentTime + duration + 0.02);
      } catch (error) {
        return;
      }
    }
  }

  root.PipeConnectApp = PipeConnectApp;
})(typeof window !== "undefined" ? window : globalThis);
