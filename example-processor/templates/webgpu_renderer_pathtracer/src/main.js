import "./style.css"; // For webpack support

import * as THREE from "three/webgpu";

import WebGPU from "three/addons/capabilities/WebGPU.js";
import { Inspector } from "three/addons/inspector/Inspector.js";
import { LoadingScreen } from "three/addons/misc/LoadingScreen.js";

import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import {
  abs,
  cameraViewMatrix,
  color,
  dot,
  fract,
  mix,
  modelNormalMatrix,
  mx_cell_noise_float,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_float,
  normalView,
  positionLocal,
  sin,
  smoothstep,
  step,
  vec3,
  vec4,
} from "three/tsl";
import { WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { GenerateMeshBVHWorker } from "three-mesh-bvh/worker";

// "rotation" turns the model about Y, "lift" raises it off the floor by a fraction of its
// height, "distance" scales how far back the camera starts, and "setup" builds the scene from the
// loaded model
const MODELS = {
  "Steampunk Camera": { url: "models/gltf/steampunk_camera.glb" },
  "TSL Shader Balls": {
    url: "models/gltf/ShaderBall.glb",
    setup: createShaderBalls,
    distance: 0.8,
  },
  "Iridescent Dish With Olives": {
    url: "models/gltf/IridescentDishWithOlives.glb",
    rotation: Math.PI / 3,
    distance: 0.7,
  },
  "Anisotropy Barn Lamp": {
    url: "models/gltf/AnisotropyBarnLamp.glb",
    lift: 0.05,
  },
  "Venice Mask": { url: "models/gltf/venice_mask.glb" },
  "Damaged Helmet": {
    url: "models/gltf/DamagedHelmet/glTF/DamagedHelmet.gltf",
  },
};

let camera, scene, renderer, controls, gui;
let pathTracer, floor, model;

const params = {
  enable: true,
  model: "Steampunk Camera",
  resolutionScale: 1,
  roughness: 0.2,
  metalness: 0.2,
  samples: 0,
};

if (WebGPU.isAvailable() === false) {
  document.body.appendChild(WebGPU.getErrorMessage());
  throw new Error("No WebGPU support");
}

init();

async function init() {
  camera = new PerspectiveCamera(
    45,
    window.innerWidth / window.innerHeight,
    0.01,
    100
  );

  renderer = new WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.inspector = new Inspector();

  const loadingScreen = new LoadingScreen(renderer);
  loadingScreen.show();

  document.body.appendChild(renderer.domElement);

  await renderer.init();

  pathTracer = new WebGPUPathTracer(renderer);

  // build the BVHs in a worker so loading a model doesn't block the page
  pathTracer.setBVHWorker(GenerateMeshBVHWorker);
  pathTracer.minSamples = 3;
  pathTracer.maxSamples = 32;
  pathTracer.renderScale = params.resolutionScale;
  pathTracer.addEventListener("progress", ({ samples }) => {
    if (samples) {
      params.samples = Math.floor(samples.avg);
    }
  });

  scene = new Scene();
  scene.background = new Color(0xeeeeee);

  // a floor that fades out toward the edges
  floor = new Mesh(
    new PlaneGeometry(),
    new MeshStandardMaterial({
      side: DoubleSide,
      roughness: params.roughness,
      metalness: params.metalness,
      map: generateRadialFloorTexture(1024),
      transparent: true,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.addEventListener("change", () => {
    pathTracer.updateCamera();
  });

  window.addEventListener("resize", onWindowResize);
  onWindowResize();

  createGUI();

  const envMap = await new HDRLoader()
    .setPath("textures/equirectangular/")
    .loadAsync("blouberg_sunrise_2_1k.hdr");
  envMap.mapping = EquirectangularReflectionMapping;
  scene.environment = envMap;

  await loadModel();

  renderer.setAnimationLoop(animate);
}

async function loadModel() {
  const {
    url,
    rotation = 0,
    lift = 0,
    distance = 1,
    setup = null,
  } = MODELS[params.model];
  const gltf = await new GLTFLoader()
    .setDRACOLoader(new DRACOLoader())
    .loadAsync(url);

  if (model) {
    scene.remove(model);
  }

  model = setup ? setup(gltf.scene) : gltf.scene;
  model.rotation.y = rotation;
  model.updateMatrixWorld();
  scene.add(model);

  // place the floor under the model, then raise the model if asked
  const bbox = new Box3().setFromObject(model);
  const size = bbox.getSize(new Vector3());
  const radius = Math.max(size.x, size.y, size.z) * 0.6;

  floor.scale.setScalar(radius * 8);
  floor.position.y = bbox.min.y;

  model.position.y = lift * size.y;
  model.updateMatrixWorld();

  // frame the model
  controls.target0.copy(bbox.getCenter(new Vector3()));
  controls.target0.y += model.position.y;
  controls.position0
    .set(2.3, 1, 2)
    .multiplyScalar(radius * distance)
    .add(controls.target0);
  controls.reset();

  await pathTracer.setScene(scene, camera);
}

// a grid of shader balls with procedural TSL node materials, which the path tracer evaluates at each hit. The
// calibration core keeps the model's neutral gray
function createShaderBalls(prefab) {
  const materials = [
    createHolographicMaterial(),
    createNeonMaterial(),
    createAnodizedMaterial(),
    createWoodMaterial(),
    createGlassMaterial(),
    createMarbleMaterial(),
  ];

  const columns = 3;
  const rows = materials.length / columns;
  const spacing =
    new Box3().setFromObject(prefab).getSize(new Vector3()).x * 1.6;

  const group = new Group();
  materials.forEach((material, i) => {
    const ball = prefab.clone();
    const column = i % columns;
    const row = Math.floor(i / columns);
    ball.position.set(
      (column - (columns - 1) / 2) * spacing,
      0,
      (row - (rows - 1) / 2) * spacing
    );
    ball.getObjectByName("Preview_Mesh").material = material;
    group.add(ball);
  });

  return group;
}

// polished white marble with dark veins where warped stripes cross zero
function createMarbleMaterial() {
  const material = new MeshPhysicalNodeMaterial({ roughness: 0.15 });
  const veins = mx_fractal_noise_float(positionLocal.mul(1.5), 4)
    .mul(3)
    .add(positionLocal.x.mul(2))
    .sin()
    .abs()
    .pow(0.3);
  material.colorNode = mix(color(0x2b3036), color(0xf2eee8), veins);
  return material;
}

// the view space normal bumped by "height", a procedural height of the local position, from its gradient by
// forward differences
function bumpNormal(height, amount, epsilon = 0.002) {
  const center = height(positionLocal);
  const difference = (offset) => height(positionLocal.add(offset)).sub(center);
  const gradient = vec3(
    difference(vec3(epsilon, 0, 0)),
    difference(vec3(0, epsilon, 0)),
    difference(vec3(0, 0, epsilon))
  ).div(epsilon);

  // the gradient in view space, along the surface
  const viewGradient = cameraViewMatrix.mul(
    vec4(modelNormalMatrix.mul(gradient), 0)
  ).xyz;
  const surfaceGradient = viewGradient.sub(
    normalView.mul(dot(viewGradient, normalView))
  );
  return normalView.sub(surfaceGradient.mul(amount)).normalize();
}

// matte holographic foil: embossed diamond cushions under an iridescent film whose thickness follows the bumped
// normal, so each cushion's slopes catch different colors
function createHolographicMaterial() {
  const material = new MeshPhysicalNodeMaterial({
    color: 0xd0d0d8,
    metalness: 1,
    roughness: 0.3,
    iridescence: 1,
    iridescenceIOR: 1.8,
  });
  const diamonds = (p) =>
    abs(sin(p.x.add(p.y).mul(36)))
      .mul(abs(sin(p.x.sub(p.y).mul(36))))
      .mul(abs(sin(p.z.mul(51))));
  const normal = bumpNormal(diamonds, 0.005, 0.0017);
  material.normalNode = normal;
  material.iridescenceThicknessNode = normal.x
    .add(normal.y)
    .mul(0.25)
    .add(0.5)
    .mul(500)
    .add(250);
  return material;
}

// thick red orange glass with a hammered surface, refracting the core inside it
function createGlassMaterial() {
  const material = new MeshPhysicalNodeMaterial({
    transmission: 1,
    thickness: 0.5,
    roughness: 0.2,
    attenuationColor: 0x26c6da,
    attenuationDistance: 1,
  });
  material.normalNode = bumpNormal(
    (p) => mx_worley_noise_float(p.mul(8)).pow(2),
    0.016
  );
  return material;
}

// wood: annual rings around a slightly leaning pith, irregular from slow growth, each ramping from pale earlywood
// to darker latewood and dropping back sharply, with darkness varying ring to ring, faint sunken pores along the
// fibers and broad color variation, under a clear coat
function createWoodMaterial() {
  const unit = (value) => value.mul(0.5).add(0.5);
  const getPith = (p) =>
    p.add(vec3(p.y.mul(0.08).add(0.35), 0, p.y.mul(-0.05).add(0.2)));
  const getPores = (p) =>
    smoothstep(
      0.55,
      0.9,
      unit(mx_noise_float(getPith(p).mul(vec3(90, 4, 90))))
    ).mul(0.08);

  const pith = getPith(positionLocal);
  const ringPosition = pith.xz
    .length()
    .add(mx_fractal_noise_float(pith.mul(vec3(0.9, 0.25, 0.9)), 3).mul(0.12))
    .mul(6);
  const ring = fract(ringPosition);
  const latewood = smoothstep(0.35, 0.95, ring)
    .pow(2)
    .mul(smoothstep(1, 0.97, ring));
  const earlywood = mix(
    color(0xc89466),
    color(0xd6a77a),
    unit(mx_fractal_noise_float(pith.mul(vec3(0.6, 0.2, 0.6)), 2))
  );
  const latewoodColor = mix(
    color(0x8a5530),
    color(0x6e3f20),
    mx_cell_noise_float(ringPosition)
  );

  const material = new MeshPhysicalNodeMaterial({
    roughness: 0.5,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  });
  material.colorNode = mix(earlywood, latewoodColor, latewood.mul(0.75)).mul(
    getPores(positionLocal).oneMinus()
  );
  material.normalNode = bumpNormal((p) => getPores(p).negate(), 0.01);
  return material;
}

// polished anodized titanium fading from deep blue into teal up the ball
function createAnodizedMaterial() {
  const material = new MeshPhysicalNodeMaterial({
    metalness: 1,
    roughness: 0.25,
  });
  const fade = smoothstep(
    -0.8,
    0.8,
    positionLocal.y.add(mx_noise_float(positionLocal.mul(2)).mul(0.2))
  );
  material.colorNode = mix(color(0xff5722), color(0xff9800), fade);
  return material;
}

// diagonal bands of light over dark gloss, which also light the scene around them
function createNeonMaterial() {
  const material = new MeshPhysicalNodeMaterial({
    color: 0x0b0b0d,
    roughness: 0.35,
  });
  const band = step(0.5, fract(positionLocal.x.add(positionLocal.y).mul(4)));
  material.emissiveNode = color(0x38c8ff).mul(band).mul(6);
  return material;
}

function onWindowResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;

  renderer.setSize(w, h);
  renderer.setPixelRatio(window.devicePixelRatio);

  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  pathTracer.updateCamera();
}

function createGUI() {
  gui = renderer.inspector.createParameters("Settings");
  gui.add(params, "model", Object.keys(MODELS)).onChange(loadModel);
  gui.add(params, "enable");
  gui.add(params, "resolutionScale", 0.1, 1.0, 0.1).onChange((v) => {
    pathTracer.renderScale = v;
    pathTracer.reset();
  });
  gui
    .add(params, "roughness", 0, 1)
    .name("floor roughness")
    .onChange((v) => {
      floor.material.roughness = v;
      pathTracer.updateMaterials();
    });
  gui
    .add(params, "metalness", 0, 1)
    .name("floor metalness")
    .onChange((v) => {
      floor.material.metalness = v;
      pathTracer.updateMaterials();
    });

  const renderFolder = gui.addFolder("Render");
  const samplesUIValue = renderFolder.addString(params, "samples").listen();
  samplesUIValue.input.disabled = true;
}

//

function animate() {
  if (params.enable) {
    pathTracer.renderSample();
  } else {
    renderer.render(scene, camera);
  }
}

function generateRadialFloorTexture(dim) {
  const data = new Uint8Array(dim * dim * 4);

  for (let x = 0; x < dim; x++) {
    for (let y = 0; y < dim; y++) {
      const xNorm = x / (dim - 1);
      const yNorm = y / (dim - 1);

      const xCent = 2.0 * (xNorm - 0.5);
      const yCent = 2.0 * (yNorm - 0.5);
      let a = Math.max(
        Math.min(1.0 - Math.sqrt(xCent ** 2 + yCent ** 2), 1.0),
        0.0
      );
      a = a ** 1.5;
      a = a * 1.5;
      a = Math.min(a, 1.0);

      const i = y * dim + x;
      data[i * 4 + 0] = 255;
      data[i * 4 + 1] = 255;
      data[i * 4 + 2] = 255;
      data[i * 4 + 3] = a * 255;
    }
  }

  const tex = new DataTexture(data, dim, dim);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
