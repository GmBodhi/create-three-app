import "./style.css"; // For webpack support

import * as THREE from "three/webgpu";
import {
  pass,
  texture,
  uniform,
  output,
  mrt,
  velocity,
  uv,
  screenUV,
  vec4,
} from "three/tsl";
import { motionBlur } from "three/addons/tsl/display/MotionBlur.js";

import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { Inspector } from "three/addons/inspector/Inspector.js";

let camera, scene, renderer;
let boxLeft, boxRight, morphLeft, morphRight, model, mixer, timer;
let renderPipeline;
let controls;

const params = {
  speed: 1.0,
};

init();

function init() {
  camera = new PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.25,
    30
  );
  camera.position.set(0, 1.5, 4.5);

  scene = new Scene();
  scene.fog = new Fog(0x0487e2, 7, 25);

  const sunLight = new DirectionalLight(0xffe499, 5);
  sunLight.castShadow = true;
  sunLight.shadow.camera.near = 0.1;
  sunLight.shadow.camera.far = 10;
  sunLight.shadow.camera.right = 2;
  sunLight.shadow.camera.left = -2;
  sunLight.shadow.camera.top = 2;
  sunLight.shadow.camera.bottom = -2;
  sunLight.shadow.mapSize.width = 1024;
  sunLight.shadow.mapSize.height = 1024;
  sunLight.position.set(4, 4, 2);

  const waterAmbientLight = new HemisphereLight(0x333366, 0x74ccf4, 5);
  const skyAmbientLight = new HemisphereLight(0x74ccf4, 0, 1);

  scene.add(sunLight);
  scene.add(skyAmbientLight);
  scene.add(waterAmbientLight);

  timer = new Timer();
  timer.connect(document);

  // animated model

  const loader = new GLTFLoader();
  loader.load("models/gltf/Xbot.glb", function (gltf) {
    model = gltf.scene;

    model.rotation.y = Math.PI / 2;

    model.traverse(function (child) {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });

    mixer = new AnimationMixer(model);

    const action = mixer.clipAction(gltf.animations[3]);
    action.play();

    scene.add(model);
  });

  // textures

  const textureLoader = new TextureLoader();

  const floorColor = textureLoader.load(
    "textures/floors/FloorsCheckerboard_S_Diffuse.jpg"
  );
  floorColor.wrapS = RepeatWrapping;
  floorColor.wrapT = RepeatWrapping;
  floorColor.colorSpace = SRGBColorSpace;

  const floorNormal = textureLoader.load(
    "textures/floors/FloorsCheckerboard_S_Normal.jpg"
  );
  floorNormal.wrapS = RepeatWrapping;
  floorNormal.wrapT = RepeatWrapping;

  // floor

  const floorUV = uv().mul(5);

  const floorMaterial = new MeshPhongNodeMaterial();
  floorMaterial.colorNode = texture(floorColor, floorUV);

  const floor = new Mesh(new BoxGeometry(15, 0.001, 15), floorMaterial);
  floor.receiveShadow = true;

  floor.position.set(0, 0, 0);
  scene.add(floor);

  const walls = new Mesh(
    new BoxGeometry(15, 15, 15),
    new MeshPhongNodeMaterial({
      colorNode: floorMaterial.colorNode,
      side: BackSide,
    })
  );
  scene.add(walls);

  const map = new TextureLoader().load("textures/uv_grid_opengl.jpg");
  map.colorSpace = SRGBColorSpace;

  const geometry = new TorusGeometry(0.8);
  const material = new MeshBasicMaterial({ map });

  boxRight = new Mesh(geometry, material);
  boxRight.position.set(3.5, 1.5, -4);
  scene.add(boxRight);

  boxLeft = new Mesh(geometry, material);
  boxLeft.position.set(-3.5, 1.5, 4);
  scene.add(boxLeft);

  // morph targets

  const morphGeometry = new BoxGeometry(1.4, 1.4, 1.4, 16, 16, 16);
  const positionAttribute = morphGeometry.attributes.position;
  const spherePositions = new Float32Array(positionAttribute.count * 3);
  const vertex = new Vector3();

  for (let i = 0; i < positionAttribute.count; i++) {
    vertex
      .fromBufferAttribute(positionAttribute, i)
      .setLength(0.9)
      .toArray(spherePositions, i * 3);
  }

  morphGeometry.morphAttributes.position = [
    new Float32BufferAttribute(spherePositions, 3),
  ];

  morphRight = new Mesh(morphGeometry, material);
  morphRight.morphTargetInfluences[0] = 0.5;
  morphRight.position.set(3.5, 1.5, 4);
  scene.add(morphRight);

  morphLeft = new Mesh(morphGeometry, material);
  morphLeft.position.set(-3.5, 1.5, -4);
  scene.add(morphLeft);

  // renderer

  renderer = new WebGPURenderer();
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setAnimationLoop(animate);
  renderer.shadowMap.enabled = true;
  renderer.inspector = new Inspector();
  document.body.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.minDistance = 1;
  controls.maxDistance = 10;
  controls.maxPolarAngle = Math.PI / 2;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1;
  controls.target.set(0, 1, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;
  controls.update();

  // post-processing

  const blurAmount = uniform(1);

  const scenePass = pass(scene, camera);

  scenePass.setMRT(
    mrt({
      output,
      velocity,
    })
  );

  const beauty = scenePass.getTextureNode().toInspector("Color");
  const vel = scenePass
    .getTextureNode("velocity")
    .toInspector("Velocity")
    .mul(blurAmount);

  const velocityTexture = scenePass.getTexture("velocity");
  velocityTexture.format = RGFormat;

  const mBlur = motionBlur(beauty, vel);

  const vignette = screenUV
    .distance(0.5)
    .remap(0.6, 1)
    .mul(2)
    .clamp()
    .oneMinus();

  renderPipeline = new RenderPipeline(renderer);
  renderPipeline.outputNode = vec4(mBlur.mul(vignette).rgb, mBlur.a);

  //

  const gui = renderer.inspector.createParameters("Motion Blur Settings");
  gui.add(controls, "autoRotate");
  gui.add(blurAmount, "value", 0, 3).name("blur amount");
  gui.add(params, "speed", 0, 2);

  //

  window.addEventListener("resize", onWindowResize);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();

  renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
  timer.update();

  controls.update();

  const delta = timer.getDelta();
  const speed = params.speed;

  boxRight.rotation.y += delta * 4 * speed;
  boxLeft.scale.setScalar(1 + Math.sin(timer.getElapsed() * 10 * speed) * 0.2);

  morphRight.rotation.y += delta * 4 * speed;
  morphLeft.morphTargetInfluences[0] =
    0.5 + Math.sin(timer.getElapsed() * 10 * speed) * 0.5;

  if (model) {
    mixer.update(delta * speed);
  }

  renderPipeline.render();
}
