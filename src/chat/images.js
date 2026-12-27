import { autosizeInput } from './view.js';
import { MAX_IMAGES_PER_MESSAGE } from '../core/config.js';
import { modelLacksVision } from '../core/connection.js';
import { els } from '../core/dom.js';
import { on } from '../core/events.js';
import { state } from '../core/store.js';
import { makeId } from '../core/utils.js';

// 隐藏文件输入框的当前接收者（输入框增补图片 / 编辑气泡增补图片）
export let imagePickerHandler = null;

/* ===== 图片：粘贴预览、缩略图、大图预览与消息载荷转换 ===== */

export function imageFilesFromDataTransfer(dataTransfer) {
    if (!dataTransfer) return [];
    const files = [];
    if (dataTransfer.items) {
        for (const item of dataTransfer.items) {
            if (item.kind !== 'file') continue;
            const file = item.getAsFile();
            if (file && file.type.startsWith('image/')) files.push(file);
        }
    }
    if (!files.length && dataTransfer.files) {
        for (const file of dataTransfer.files) {
            if (file && file.type.startsWith('image/')) files.push(file);
        }
    }
    return files;
}

export function readImageFile(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type.startsWith('image/')) {
            reject(new Error('不是图片文件'));
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.onload = () => {
            const original = String(reader.result || '');
            const image = new Image();
            image.onerror = () => resolve({
                id: makeId(), name: file.name || '图片', mime: file.type,
                dataUrl: original, width: 0, height: 0
            });
            image.onload = () => {
                const maxSide = 1280;
                const ratio = Math.min(1, maxSide / Math.max(image.width || 1, image.height || 1));
                const width = Math.max(1, Math.round((image.width || 1) * ratio));
                const height = Math.max(1, Math.round((image.height || 1) * ratio));
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d');
                context.drawImage(image, 0, 0, width, height);
                // llama.cpp 的图像解码只认 PNG/JPEG，不支持 WebP（会报
                // "Failed to load image or audio file"）。
                // 采样检测透明通道：带透明的图转 JPEG 会变黑底，保留 PNG；其余用 JPEG 体积更小。
                let hasAlpha = false;
                try {
                    const sampleW = Math.min(width, 64);
                    const sampleH = Math.min(height, 64);
                    const sc = document.createElement('canvas');
                    sc.width = sampleW; sc.height = sampleH;
                    const sctx = sc.getContext('2d');
                    sctx.drawImage(image, 0, 0, sampleW, sampleH);
                    const px = sctx.getImageData(0, 0, sampleW, sampleH).data;
                    for (let i = 3; i < px.length; i += 4) {
                        if (px[i] < 250) { hasAlpha = true; break; }
                    }
                } catch { hasAlpha = /png/i.test(file.type || ''); }

                let dataUrl = '';
                try {
                    dataUrl = hasAlpha
                        ? canvas.toDataURL('image/png')
                        : canvas.toDataURL('image/jpeg', 0.9);
                } catch {
                    try { dataUrl = canvas.toDataURL('image/png'); } catch { dataUrl = original; }
                }
                if (!dataUrl || !dataUrl.startsWith('data:image/')) {
                    try { dataUrl = canvas.toDataURL('image/png'); } catch { dataUrl = original; }
                }
                const mime = dataUrl.startsWith('data:image/png')
                    ? 'image/png'
                    : dataUrl.startsWith('data:image/jpeg')
                        ? 'image/jpeg'
                        : (file.type || 'image/png');
                resolve({
                    id: makeId(),
                    name: file.name || '图片',
                    mime,
                    dataUrl,
                    width, height
                });
            };
            image.src = original;
        };
        reader.readAsDataURL(file);
    });
}

export async function filesToImages(files, existingCount) {
    const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - (existingCount || 0));
    const images = [];
    for (const file of Array.from(files || []).slice(0, room)) {
        try {
            images.push(await readImageFile(file));
        } catch (error) {
            console.warn('[Images] 跳过无法读取的文件:', error);
        }
    }
    return images;
}

export function createImageThumb(image, onRemove) {
    const wrap = document.createElement('div');
    wrap.className = 'image-thumb';
    const img = document.createElement('img');
    img.src = image.dataUrl;
    img.alt = image.name || '图片';
    img.title = (image.name || '图片') + ' · 点击查看大图';
    img.addEventListener('click', event => {
        event.stopPropagation();
        openImageLightbox(image.dataUrl, image.name || '图片');
    });
    wrap.appendChild(img);
    if (onRemove) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'image-thumb-remove';
        remove.title = '移除图片';
        remove.setAttribute('aria-label', '移除图片');
        remove.textContent = '×';
        remove.addEventListener('click', event => {
            event.stopPropagation();
            onRemove();
        });
        wrap.appendChild(remove);
    }
    return wrap;
}

export function openImageLightbox(dataUrl, name) {
    if (!els.imageLightbox || !els.imageLightboxImg) return;
    els.imageLightboxImg.src = dataUrl;
    els.imageLightboxImg.alt = name || '图片';
    if (els.imageLightboxName) els.imageLightboxName.textContent = name || '';
    els.imageLightbox.classList.remove('hidden');
}

export function closeImageLightbox() {
    if (!els.imageLightbox) return;
    els.imageLightbox.classList.add('hidden');
    if (els.imageLightboxImg) els.imageLightboxImg.removeAttribute('src');
}

export function initImageLightbox() {
    if (!els.imageLightbox) return;
    els.imageLightboxClose.addEventListener('click', event => {
        event.stopPropagation();
        closeImageLightbox();
    });
    els.imageLightbox.addEventListener('click', event => {
        if (event.target === els.imageLightbox) closeImageLightbox();
    });
}

// 当前模型不支持图片且已贴图时，在输入框内显示发送前提示并把缩略图标红
export function renderVisionWarning() {
    const blocked = state.pendingImages.length > 0 && modelLacksVision();
    if (els.composerVisionWarning) els.composerVisionWarning.classList.toggle('hidden', !blocked);
    if (els.composerImages) els.composerImages.classList.toggle('unsupported', blocked);
}

// 按回车被拦截时抖动提示条，明确告知为什么发不出去
export function pulseVisionWarning() {
    renderVisionWarning();
    const el = els.composerVisionWarning;
    if (!el || el.classList.contains('hidden')) return;
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
}

export function renderPendingImages() {
    if (!els.composerImages) return;
    els.composerImages.innerHTML = '';
    els.composerImages.classList.toggle('has-images', state.pendingImages.length > 0);
    state.pendingImages.forEach((image, index) => {
        els.composerImages.appendChild(createImageThumb(image, () => {
            state.pendingImages.splice(index, 1);
            renderPendingImages();
        }));
    });
    renderVisionWarning();
    autosizeInput();
}

export async function addComposerImages(files) {
    const images = await filesToImages(files, state.pendingImages.length);
    if (!images.length) return;
    state.pendingImages.push(...images);
    renderPendingImages();
}

export function clearPendingImages() {
    state.pendingImages = [];
    renderPendingImages();
}

export function openImagePicker(handler) {
    if (!els.imageFileInput) return;
    imagePickerHandler = handler;
    els.imageFileInput.value = '';
    els.imageFileInput.click();
}

export function initImagePicker() {
    if (!els.imageFileInput) return;
    els.imageFileInput.addEventListener('change', async () => {
        const files = Array.from(els.imageFileInput.files || []);
        const handler = imagePickerHandler;
        imagePickerHandler = null;
        els.imageFileInput.value = '';
        if (handler) await handler(files);
    });
    els.imageFileInput.addEventListener('cancel', () => {
        imagePickerHandler = null;
    });
}

export function initImagePaste() {
    if (!els.promptBox) return;
    els.promptBox.addEventListener('paste', async event => {
        const files = imageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        await addComposerImages(files);
    });
    els.promptBox.addEventListener('dragover', event => {
        if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
    });
    els.promptBox.addEventListener('drop', async event => {
        const files = imageFilesFromDataTransfer(event.dataTransfer);
        if (!files.length) return;
        event.preventDefault();
        await addComposerImages(files);
    });
}

// 网关 /health 上报的图片能力变化时，刷新输入框内的提示（如切换了模型）
on('model:vision', renderVisionWarning);
