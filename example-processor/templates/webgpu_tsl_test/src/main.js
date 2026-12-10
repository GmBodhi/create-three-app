import "./style.css"; // For webpack support

import * as THREE from ".three/examples/src/Three.WebGPU.js";
import * as TSL from ".three/examples/src/Three.TSL.js";

import { cases } from ".three/examples/test/unit/tsl/cases.js";
import { generateCode } from ".three/examples/test/unit/tsl/code.js";

const casesSource = (
  await (await fetch(".three/examples/test/unit/tsl/cases.js")).text()
)
  .replace(/\r\n/g, "\n")
  .split("\n");

// the scope of an edited case

const scope = {};

for (const module of [THREE, TSL]) {
  for (const key of Object.keys(module)) {
    if (/^[A-Za-z_$][\w$]*$/.test(key)) scope[key] = module[key];
  }
}

const scopeNames = Object.keys(scope);
const scopeValues = Object.values(scope);

// state

const names = Object.keys(cases);
const edits = new Map();

const hashName = decodeURIComponent(location.hash.slice(1)).replace(/_/g, " ");

const options = {
  name: names.find((name) => name === hashName) || names[0],
  language:
    new URLSearchParams(location.search).get("language") === "glsl"
      ? "glsl"
      : "wgsl",
};

//

function getSource(name) {
  if (edits.has(name)) return edits.get(name);

  // the comments above the case in cases.js

  const comments = [];

  for (
    let i =
      casesSource.findIndex((line) => line.startsWith(`\t'${name}':`)) - 1;
    i >= 0 && casesSource[i].startsWith("\t//");
    i--
  ) {
    comments.unshift(casesSource[i].slice(1));
  }

  // the code of the case without the indentation of cases.js

  const lines = cases[name].toString().split("\n");
  const indent = (line) => line.match(/^\t*/)[0].length;
  const indents = lines
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map(indent);
  const min = indents.length > 0 ? Math.min(...indents) : 0;

  const code = [
    lines[0],
    ...lines.slice(1).map((line) => line.slice(Math.min(min, indent(line)))),
  ];

  return [...comments, ...code].join("\n");
}

function compile(name, language) {
  const messages = [];
  const { warn, error } = console;

  console.warn = (...args) => messages.push("// warning: " + args.join(" "));
  console.error = (...args) => messages.push("// error: " + args.join(" "));

  try {
    let createNode = cases[name];

    if (edits.has(name)) {
      const value = new Function(
        ...scopeNames,
        `'use strict';\nreturn (\n${edits.get(name)}\n);`
      )(...scopeValues);

      createNode = typeof value === "function" ? value : () => value;
    }

    const code = generateCode(createNode, language);

    return messages.length > 0 ? messages.join("\n") + "\n\n" + code : code;
  } catch (e) {
    return messages.concat("// " + e.message).join("\n") + "\n";
  } finally {
    console.warn = warn;
    console.error = error;
  }
}

// list

const list = document.getElementById("list");
const filter = document.getElementById("filter");
const items = new Map();

for (const name of names) {
  const item = document.createElement("li");
  item.textContent = name;
  item.title = name;
  item.addEventListener("click", () => select(name));

  list.appendChild(item);
  items.set(name, item);
}

filter.addEventListener("input", () => {
  const text = filter.value.toLowerCase();

  for (const [name, item] of items)
    item.hidden = name.toLowerCase().includes(text) === false;
});

// editors

window.require.config({
  paths: { vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs" },
});

const monaco = await new Promise((resolve) =>
  window.require(["vs/editor/editor.main"], () => resolve(window.monaco))
);

monaco.editor.defineTheme("tsl", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#111111",
    "editor.lineHighlightBackground": "#181818",
    "editor.lineHighlightBorder": "#00000000",
    "editorLineNumber.foreground": "#3a3a3a",
    "editorLineNumber.activeForeground": "#6a6a6a",
    "editorIndentGuide.background1": "#1e1e1e",
    "editorIndentGuide.activeBackground1": "#2c2c2c",
    "scrollbarSlider.background": "#2a2a2a80",
  },
});

const editorOptions = {
  theme: "tsl",
  automaticLayout: true,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  fontSize: 13,
  lineHeight: 21,
  padding: { top: 16, bottom: 16 },
  minimap: { enabled: false },
  folding: false,
  glyphMargin: false,
  lineDecorationsWidth: 16,
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  scrollBeyondLastLine: false,
  scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
  tabSize: 4,
  insertSpaces: false,
  wordWrap: "on",
};

const source = monaco.editor.create(document.getElementById("source"), {
  ...editorOptions,
  language: "javascript",
});
const result = monaco.editor.create(document.getElementById("result"), {
  ...editorOptions,
  readOnly: true,
  renderLineHighlight: "none",
  domReadOnly: true,
});

const title = document.getElementById("title");
const reset = document.getElementById("reset");
const languageButtons = document.querySelectorAll(".languages button");

function showResult() {
  for (const button of languageButtons)
    button.classList.toggle(
      "active",
      button.dataset.language === options.language
    );

  result.setValue(compile(options.name, options.language));
  monaco.editor.setModelLanguage(
    result.getModel(),
    options.language === "wgsl" ? "wgsl" : "c"
  );

  items.get(options.name).classList.toggle("edited", edits.has(options.name));
  reset.hidden = edits.has(options.name) === false;
}

let updatingSource = false;

function select(name) {
  items.get(options.name).classList.remove("selected");
  items.get(name).classList.add("selected");
  items.get(name).scrollIntoView({ block: "nearest" });

  options.name = name;
  history.replaceState(
    null,
    "",
    location.search + "#" + encodeURIComponent(name.replace(/ /g, "_"))
  );

  title.textContent = name;

  updatingSource = true;
  source.setValue(getSource(name));
  updatingSource = false;

  showResult();
}

let timeout = null;

source.getModel().onDidChangeContent(() => {
  if (updatingSource) return;

  const name = options.name;
  const value = source.getValue();

  clearTimeout(timeout);

  timeout = setTimeout(() => {
    edits.set(name, value);
    items.get(name).classList.add("edited");

    if (name === options.name) showResult();
  }, 300);
});

reset.addEventListener("click", () => {
  edits.delete(options.name);
  select(options.name);
});

for (const button of languageButtons) {
  button.addEventListener("click", () => {
    options.language = button.dataset.language;
    showResult();
  });
}

select(options.name);
items.get(options.name).scrollIntoView({ block: "center" });
