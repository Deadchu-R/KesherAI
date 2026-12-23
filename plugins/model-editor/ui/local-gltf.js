// three.js's GLTFLoader reads pictures and buffers with fetch() (ImageBitmapLoader, FileLoader), which this page's
// `connect-src 'none'` refuses, also for data: and blob: addresses: a GLB lost its textures and a .gltf did not open.
// Here pictures go through an <img> (TextureLoader) and buffers are decoded or read from the files the person chose.
import { dataUrlBlob } from "./data-url.js";

/**
 * A GLTFLoader that loads nothing over fetch.
 *
 * @param three - `{ GLTFLoader, TextureLoader }`.
 * @param manager - The loading manager, when there is one.
 * @param fileOf - The chosen file behind an address a .gltf names (a buffer next to it), if any.
 * @returns The loader.
 */
export function localGltfLoader({ GLTFLoader, TextureLoader }, manager, fileOf) {
  const loader = new GLTFLoader(manager);
  loader.register((parser) => {
    parser.textureLoader = new TextureLoader(parser.options.manager);
    parser.textureLoader.setCrossOrigin(parser.options.crossOrigin);
    parser.fileLoader.load = (url, onLoad, onProgress, onError) => {
      Promise.resolve()
        .then(() => {
          const file = /^data:/i.test(url) ? dataUrlBlob(url) : fileOf?.(url);
          if (!file) throw new Error(`Missing file: ${url.split("/").pop()}`);
          return file.arrayBuffer();
        })
        .then(onLoad, onError);
    };
    return { name: "KESHER_local_files" };
  });
  return loader;
}
