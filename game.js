(function (root) {
  "use strict";

  const STORAGE_KEY = "pipe-connect-game-state-v1";
  const UP = 1;
  const RIGHT = 2;
  const DOWN = 4;
  const LEFT = 8;

  const DIRECTIONS = [
    { name: "up", label: "上", bit: UP, opposite: DOWN, dr: -1, dc: 0 },
    { name: "right", label: "右", bit: RIGHT, opposite: LEFT, dr: 0, dc: 1 },
    { name: "down", label: "下", bit: DOWN, opposite: UP, dr: 1, dc: 0 },
    { name: "left", label: "左", bit: LEFT, opposite: RIGHT, dr: 0, dc: -1 },
  ];

  const PIPE_BITS = {
    I: UP | DOWN,
    L: UP | RIGHT,
    T: UP | RIGHT | DOWN,
    X: UP | RIGHT | DOWN | LEFT,
  };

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

  const DIFFICULTIES = {
    easy: {
      label: "简单",
      boardLabel: "5×5",
      totalLevels: 20,
      sizes: [5],
      minPath: 10,
      filler: [
        { type: "I", weight: 6 },
        { type: "L", weight: 5 },
        { type: "T", weight: 1 },
      ],
    },
    hard: {
      label: "困难",
      boardLabel: "8×8",
      totalLevels: 1000,
      sizes: [8],
      minPath: 24,
      filler: [
        { type: "I", weight: 3 },
        { type: "L", weight: 5 },
        { type: "T", weight: 5 },
        { type: "X", weight: 3 },
      ],
      ensureCross: true,
    },
  };

  function hashString(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  class SeededRandom {
    constructor(seed) {
      this.seed = seed >>> 0;
    }

    next() {
      this.seed += 0x6d2b79f5;
      let value = this.seed;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    }

    int(max) {
      return Math.floor(this.next() * max);
    }

    shuffle(items) {
      const copy = items.slice();
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const swapIndex = this.int(index + 1);
        const temp = copy[index];
        copy[index] = copy[swapIndex];
        copy[swapIndex] = temp;
      }
      return copy;
    }
  }

  function rotateBits(bits, turns) {
    let result = bits;
    const amount = ((turns % 4) + 4) % 4;
    for (let index = 0; index < amount; index += 1) {
      let next = 0;
      if (result & UP) next |= RIGHT;
      if (result & RIGHT) next |= DOWN;
      if (result & DOWN) next |= LEFT;
      if (result & LEFT) next |= UP;
      result = next;
    }
    return result;
  }

  function bitsFor(type, rotation) {
    return rotateBits(PIPE_BITS[type], rotation);
  }

  function bitCount(bits) {
    let count = 0;
    [UP, RIGHT, DOWN, LEFT].forEach((bit) => {
      if (bits & bit) count += 1;
    });
    return count;
  }

  function typeForBits(bits) {
    if (bits === (UP | RIGHT | DOWN | LEFT)) return "X";
    if (bitCount(bits) === 3) return "T";
    if (bits === (UP | DOWN) || bits === (RIGHT | LEFT)) return "I";
    return "L";
  }

  function rotationForBits(type, targetBits) {
    for (let rotation = 0; rotation < 4; rotation += 1) {
      if (bitsFor(type, rotation) === targetBits) return rotation;
    }
    return 0;
  }

  function keyOf(point) {
    return `${point.row},${point.col}`;
  }

  function samePoint(a, b) {
    return a.row === b.row && a.col === b.col;
  }

  function manhattan(a, b) {
    return Math.abs(a.row - b.row) + Math.abs(a.col - b.col);
  }

  function inBounds(row, col, size) {
    return row >= 0 && col >= 0 && row < size && col < size;
  }

  function edgePoint(edge, size, rng) {
    if (edge === 0) return { row: 0, col: rng.int(size) };
    if (edge === 1) return { row: rng.int(size), col: size - 1 };
    if (edge === 2) return { row: size - 1, col: rng.int(size) };
    return { row: rng.int(size), col: 0 };
  }

  function outsideBitForEdge(edge) {
    return [UP, RIGHT, DOWN, LEFT][edge];
  }

  function directionName(bit) {
    return DIRECTIONS.find((direction) => direction.bit === bit).name;
  }

  function directionBetween(a, b) {
    const dr = b.row - a.row;
    const dc = b.col - a.col;
    return DIRECTIONS.find((direction) => direction.dr === dr && direction.dc === dc).bit;
  }

  function pathFallback(size) {
    const start = { row: 0, col: Math.floor(size / 2) };
    const end = { row: size - 1, col: Math.max(0, Math.floor(size / 2) - 1) };
    const path = [{ ...start }];
    let current = { ...start };
    while (current.row < size - 1) {
      current = { row: current.row + 1, col: current.col };
      path.push({ ...current });
    }
    while (current.col > end.col) {
      current = { row: current.row, col: current.col - 1 };
      path.push({ ...current });
    }
    while (current.col < end.col) {
      current = { row: current.row, col: current.col + 1 };
      path.push({ ...current });
    }
    return { path, startOutside: UP, endOutside: DOWN };
  }

  function findPathByWalk(size, start, end, minLength, rng) {
    let bestPath = null;
    for (let attempt = 0; attempt < 18; attempt += 1) {
      const path = [{ ...start }];
      const visited = new Set([keyOf(start)]);
      let current = { ...start };
      let previousDirection = null;

      while (!samePoint(current, end) && path.length < size * size) {
        const candidates = DIRECTIONS.map((direction) => {
          const next = { row: current.row + direction.dr, col: current.col + direction.dc };
          return { point: next, direction };
        }).filter((candidate) => {
          if (!inBounds(candidate.point.row, candidate.point.col, size)) return false;
          if (visited.has(keyOf(candidate.point))) return false;
          if (samePoint(candidate.point, end) && path.length + 1 < minLength) return false;
          return true;
        });

        if (!candidates.length) break;

        const ordered = rng.shuffle(candidates).sort((a, b) => {
          const aTurn = previousDirection && previousDirection !== a.direction.bit ? -0.35 : 0;
          const bTurn = previousDirection && previousDirection !== b.direction.bit ? -0.35 : 0;
          const aDistance = manhattan(a.point, end);
          const bDistance = manhattan(b.point, end);
          const aLate = path.length < minLength ? -Math.min(aDistance, size) * 0.08 : 0;
          const bLate = path.length < minLength ? -Math.min(bDistance, size) * 0.08 : 0;
          const aScore = aDistance + aTurn + aLate + rng.next() * 1.75;
          const bScore = bDistance + bTurn + bLate + rng.next() * 1.75;
          return aScore - bScore;
        });

        const chosen = ordered[0];
        current = { ...chosen.point };
        previousDirection = chosen.direction.bit;
        visited.add(keyOf(current));
        path.push({ ...current });
      }

      if (samePoint(current, end)) {
        if (path.length >= minLength) return path;
        if (!bestPath || path.length > bestPath.length) bestPath = path.slice();
      }
    }
    return bestPath;
  }

  function createRoute(size, minLength, rng) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const startEdge = rng.int(4);
      const endEdge = (startEdge + 2 + (rng.next() < 0.22 ? (rng.next() < 0.5 ? 1 : 3) : 0)) % 4;
      const start = edgePoint(startEdge, size, rng);
      const end = edgePoint(endEdge, size, rng);
      if (samePoint(start, end)) continue;
      const path = findPathByWalk(size, start, end, minLength, rng);
      if (path) {
        return {
          path,
          startOutside: outsideBitForEdge(startEdge),
          endOutside: outsideBitForEdge(endEdge),
        };
      }
    }
    return pathFallback(size);
  }

  function getLevelConfig(levelNumber, difficulty) {
    const safeDifficulty = DIFFICULTIES[difficulty] ? difficulty : "easy";
    const base = DIFFICULTIES[safeDifficulty];
    const size = base.sizes[(Math.max(1, levelNumber) - 1) % base.sizes.length];
    const growth = Math.floor((Math.max(1, levelNumber) - 1) / 4);
    const minPath = Math.min(size * size - 2, base.minPath + growth);
    return { ...base, key: safeDifficulty, size, minPath };
  }

  function normalizeMode(mode) {
    return DIFFICULTIES[mode] ? mode : "easy";
  }

  function clampLevel(mode, levelNumber) {
    const config = DIFFICULTIES[normalizeMode(mode)];
    const level = Math.max(1, Number(levelNumber) || 1);
    return Math.min(config.totalLevels, level);
  }

  function pickWeighted(rng, items) {
    const total = items.reduce((sum, item) => sum + item.weight, 0);
    let roll = rng.next() * total;
    for (const item of items) {
      roll -= item.weight;
      if (roll <= 0) return item.type;
    }
    return items[items.length - 1].type;
  }

  function randomCurrentRotation(rng, targetRotation, type) {
    if (type === "X") return rng.int(4);
    return rng.next() < 0.78 ? (targetRotation + 1 + rng.int(3)) % 4 : rng.int(4);
  }

  function buildPathBits(path, index, startOutside, endOutside) {
    let bits = 0;
    if (index === 0) bits |= startOutside;
    if (index === path.length - 1) bits |= endOutside;
    if (index > 0) bits |= directionBetween(path[index], path[index - 1]);
    if (index < path.length - 1) bits |= directionBetween(path[index], path[index + 1]);
    return bits;
  }

  function generateLevel(levelNumber, difficulty) {
    const config = getLevelConfig(levelNumber, difficulty);
    const rng = new SeededRandom(hashString(`${config.key}:${levelNumber}`));
    const route = createRoute(config.size, config.minPath, rng);
    const pathSet = new Set(route.path.map(keyOf));
    const cells = Array.from({ length: config.size }, () => Array.from({ length: config.size }, () => null));
    let pathWrongCount = 0;
    let hasCross = false;

    route.path.forEach((point, index) => {
      const targetBits = buildPathBits(route.path, index, route.startOutside, route.endOutside);
      const type = typeForBits(targetBits);
      const targetRotation = rotationForBits(type, targetBits);
      const rotation = randomCurrentRotation(rng, targetRotation, type);
      if (bitsFor(type, rotation) !== targetBits) pathWrongCount += 1;
      cells[point.row][point.col] = {
        row: point.row,
        col: point.col,
        type,
        rotation,
        initialRotation: rotation,
        targetRotation,
        targetBits,
        isPath: true,
        isStart: index === 0,
        isEnd: index === route.path.length - 1,
      };
      if (type === "X") hasCross = true;
    });

    for (let row = 0; row < config.size; row += 1) {
      for (let col = 0; col < config.size; col += 1) {
        if (pathSet.has(`${row},${col}`)) continue;
        const type = pickWeighted(rng, config.filler);
        const targetRotation = rng.int(4);
        const rotation = rng.int(4);
        cells[row][col] = {
          row,
          col,
          type,
          rotation,
          initialRotation: rotation,
          targetRotation,
          targetBits: bitsFor(type, targetRotation),
          isPath: false,
          isStart: false,
          isEnd: false,
        };
        if (type === "X") hasCross = true;
      }
    }

    if (config.ensureCross && !hasCross) {
      const fillerCell = cells.flat().find((pipe) => !pipe.isPath);
      if (fillerCell) {
        fillerCell.type = "X";
        fillerCell.rotation = rng.int(4);
        fillerCell.initialRotation = fillerCell.rotation;
        fillerCell.targetRotation = 0;
        fillerCell.targetBits = PIPE_BITS.X;
      }
    }

    if (pathWrongCount === 0) {
      const forced = route.path[Math.min(1, route.path.length - 1)];
      const pipe = cells[forced.row][forced.col];
      pipe.rotation = (pipe.targetRotation + 1) % 4;
      pipe.initialRotation = pipe.rotation;
    }

    return {
      number: Math.max(1, levelNumber),
      difficulty: config.key,
      difficultyLabel: config.label,
      size: config.size,
      cells,
      path: route.path,
      start: { ...route.path[0], outside: route.startOutside },
      end: { ...route.path[route.path.length - 1], outside: route.endOutside },
    };
  }

  function reconstructPath(previous, startKey, endKey) {
    const path = [];
    let currentKey = endKey;
    while (currentKey) {
      const parts = currentKey.split(",").map(Number);
      path.push({ row: parts[0], col: parts[1] });
      if (currentKey === startKey) break;
      currentKey = previous.get(currentKey);
    }
    return path.reverse();
  }

  function findWaterPath(level) {
    const startKey = keyOf(level.start);
    const endKey = keyOf(level.end);
    const startPipe = level.cells[level.start.row][level.start.col];
    const endPipe = level.cells[level.end.row][level.end.col];
    if (!(bitsFor(startPipe.type, startPipe.rotation) & level.start.outside)) return null;
    if (!(bitsFor(endPipe.type, endPipe.rotation) & level.end.outside)) return null;

    const queue = [{ row: level.start.row, col: level.start.col }];
    const visited = new Set([startKey]);
    const previous = new Map();

    while (queue.length) {
      const current = queue.shift();
      const currentKey = keyOf(current);
      if (currentKey === endKey) return reconstructPath(previous, startKey, endKey);
      const pipe = level.cells[current.row][current.col];
      const openings = bitsFor(pipe.type, pipe.rotation);

      DIRECTIONS.forEach((direction) => {
        if (!(openings & direction.bit)) return;
        const nextRow = current.row + direction.dr;
        const nextCol = current.col + direction.dc;
        if (!inBounds(nextRow, nextCol, level.size)) return;
        const nextPipe = level.cells[nextRow][nextCol];
        const nextOpenings = bitsFor(nextPipe.type, nextPipe.rotation);
        if (!(nextOpenings & direction.opposite)) return;
        const nextKey = `${nextRow},${nextCol}`;
        if (visited.has(nextKey)) return;
        visited.add(nextKey);
        previous.set(nextKey, currentKey);
        queue.push({ row: nextRow, col: nextCol });
      });
    }

    return null;
  }

  function loadState() {
    const defaults = {
      lastMode: "easy",
      progress: { easy: 1, hard: 1 },
      bestSteps: {},
      soundEnabled: true,
    };
    try {
      const raw = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      const lastMode = normalizeMode(parsed.lastMode || parsed.difficulty);
      const progress = { ...defaults.progress, ...(parsed.progress || {}) };
      if (parsed.currentLevel && parsed.difficulty) {
        const oldMode = normalizeMode(parsed.difficulty);
        progress[oldMode] = Math.max(Number(progress[oldMode]) || 1, Number(parsed.currentLevel) || 1);
      }
      return {
        ...defaults,
        ...parsed,
        lastMode,
        progress: {
          easy: clampLevel("easy", progress.easy),
          hard: clampLevel("hard", progress.hard),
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

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  class PipeGame {
    constructor() {
      this.state = loadState();
      this.level = null;
      this.steps = 0;
      this.hintsRemaining = 3;
      this.usedHint = false;
      this.locked = false;
      this.audioContext = null;
      this.cellButtons = new Map();
      this.flowTimers = [];
      this.elements = {
        startScreen: document.getElementById("startScreen"),
        gameScreen: document.getElementById("gameScreen"),
        startDifficulty: document.getElementById("startDifficulty"),
        continueButton: document.getElementById("continueButton"),
        newGameButton: document.getElementById("newGameButton"),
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
      this.updateStartScreen();
    }

    bindEvents() {
      this.elements.startDifficulty.addEventListener("change", () => {
        this.state.difficulty = this.elements.startDifficulty.value;
        saveState(this.state);
      });
      this.elements.continueButton.addEventListener("click", () => this.startGame(false));
      this.elements.newGameButton.addEventListener("click", () => this.startGame(true));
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
    }

    updateStartScreen() {
      this.elements.startDifficulty.value = this.state.difficulty;
      this.elements.continueButton.textContent = `继续第 ${this.state.currentLevel} 关`;
    }

    startGame(resetProgress) {
      this.state.difficulty = this.elements.startDifficulty.value;
      if (resetProgress) this.state.currentLevel = 1;
      saveState(this.state);
      this.elements.startScreen.hidden = true;
      this.elements.gameScreen.hidden = false;
      this.loadLevel(this.state.currentLevel);
    }

    loadLevel(levelNumber) {
      this.clearFlowTimers();
      this.level = generateLevel(levelNumber, this.state.difficulty);
      this.steps = 0;
      this.hintsRemaining = 3;
      this.usedHint = false;
      this.locked = false;
      this.renderBoard();
      this.syncStats();
      this.setMessage("点击管道，让入口和出口连成一条通路。");
    }

    bestKey(levelNumber) {
      return `${this.state.difficulty}:${levelNumber}`;
    }

    renderBoard() {
      this.cellButtons.clear();
      this.elements.board.innerHTML = "";
      this.elements.board.style.setProperty("--size", this.level.size);
      this.level.cells.flat().forEach((pipe) => {
        const button = document.createElement("button");
        const key = `${pipe.row},${pipe.col}`;
        button.className = "pipe-cell";
        button.type = "button";
        button.setAttribute("role", "gridcell");
        button.setAttribute("aria-label", `${PIPE_NAMES[pipe.type]}，第 ${pipe.row + 1} 行第 ${pipe.col + 1} 列，点击顺时针旋转`);
        button.dataset.row = pipe.row;
        button.dataset.col = pipe.col;
        button.innerHTML = `
          <svg class="pipe-svg" viewBox="0 0 100 100" aria-hidden="true">
            <path class="pipe-stroke" d="${PIPE_PATHS[pipe.type]}"></path>
          </svg>
        `;
        if (pipe.isStart || pipe.isEnd) {
          const direction = directionName(pipe.isStart ? this.level.start.outside : this.level.end.outside);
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
      if (!button) return;
      button.style.setProperty("--rotation", `${(pipe.visualRotation ?? pipe.rotation) * 90}deg`);
    }

    syncStats() {
      const best = this.state.bestSteps[this.bestKey(this.level.number)];
      this.elements.levelText.textContent = `${this.level.number}`;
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
      const wrongPipes = this.level.path.map((point) => this.level.cells[point.row][point.col]).filter((pipe) => bitsFor(pipe.type, pipe.rotation) !== pipe.targetBits);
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
      this.hintsRemaining = 3;
      this.usedHint = false;
      this.clearFlow();
      this.syncStats();
      this.playTone(260, 0.06, "triangle");
      this.setMessage("本关已重置，可以重新尝试。");
    }

    checkWin() {
      if (this.locked) return;
      const waterPath = findWaterPath(this.level);
      if (!waterPath) return;
      this.finishLevel(waterPath);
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
      const delay = Math.max(70, 155 - path.length * 3);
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
      const key = this.bestKey(completedLevel);
      const previousBest = this.state.bestSteps[key];
      const isNewBest = !previousBest || this.steps < previousBest;
      if (isNewBest) this.state.bestSteps[key] = this.steps;
      this.state.currentLevel = Math.max(this.state.currentLevel, completedLevel + 1);
      saveState(this.state);
      this.updateStartScreen();

      const body = document.createDocumentFragment();
      body.appendChild(createElement("p", "", `第 ${completedLevel} 关完成，用了 ${this.steps} 步。`));
      body.appendChild(createElement("p", "", isNewBest ? "这是本关新的最佳步数！" : `本关最佳步数：${previousBest} 步。`));
      body.appendChild(createElement("p", "", this.usedHint ? "本关使用过提示。" : "本关没有使用提示。"));

      this.openModal("过关了", body, [
        { label: "下一关", className: "primary-button", action: () => this.nextLevel() },
        { label: "再玩本关", className: "secondary-button", action: () => this.replayLevel(completedLevel) },
      ]);
    }

    nextLevel() {
      this.closeModal();
      this.loadLevel(this.state.currentLevel);
    }

    replayLevel(levelNumber) {
      this.closeModal();
      saveState(this.state);
      this.loadLevel(levelNumber);
    }

    openMenu() {
      const body = createElement("div", "menu-grid");
      const difficultyLabel = createElement("label", "field-label", "难度");
      difficultyLabel.setAttribute("for", "menuDifficulty");
      const difficultySelect = createElement("select", "select-control");
      difficultySelect.id = "menuDifficulty";
      difficultySelect.innerHTML = `
        <option value="easy">简单 · 5×5</option>
        <option value="medium">中等 · 6×6 / 7×7</option>
        <option value="hard">困难 · 8×8</option>
      `;
      difficultySelect.value = this.state.difficulty;
      difficultySelect.addEventListener("change", () => {
        this.state.difficulty = difficultySelect.value;
        this.state.currentLevel = 1;
        saveState(this.state);
        this.elements.startDifficulty.value = this.state.difficulty;
        this.closeModal();
        this.loadLevel(1);
      });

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

      body.append(difficultyLabel, difficultySelect, soundRow);
      body.appendChild(createElement("p", "", `当前进度：${DIFFICULTIES[this.state.difficulty].label}第 ${this.state.currentLevel} 关。`));

      this.openModal("菜单设置", body, [
        { label: "继续游戏", className: "primary-button", action: () => this.closeModal() },
        { label: "回到标题", className: "secondary-button", action: () => this.backToTitle() },
        { label: "清空进度", className: "danger-button", action: () => this.resetProgress() },
      ]);
    }

    backToTitle() {
      this.closeModal();
      this.elements.gameScreen.hidden = true;
      this.elements.startScreen.hidden = false;
      this.updateStartScreen();
    }

    resetProgress() {
      this.state.currentLevel = 1;
      this.state.bestSteps = {};
      saveState(this.state);
      this.closeModal();
      this.loadLevel(1);
      this.setMessage("进度已清空，从第一关重新开始。");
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

  const api = {
    DIRECTIONS,
    PIPE_BITS,
    DIFFICULTIES,
    SeededRandom,
    rotateBits,
    bitsFor,
    generateLevel,
    findWaterPath,
    getLevelConfig,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (root.document) {
    root.PipeConnect = api;
    root.addEventListener("DOMContentLoaded", () => {
      if (root.PipeConnectApp) {
        new root.PipeConnectApp(api);
      }
      if ("serviceWorker" in navigator && /^https?:$/.test(root.location.protocol)) {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      }
    });
  }
})(typeof window !== "undefined" ? window : globalThis);
