import { i18n } from '@/i18n';

// Ported & adapted from ui/main_window.py (scan_and_populate_tree)
import type { CameraKey } from './constants';

export interface ClipItem {
  id: string; // e.g. "SavedClips/2026-08-17_12-48-22/2026-08-17_12-37-37"
  safeId: string; // precomputed for DOM ID: e.g. "SavedClips_2026-08-17_12-48-22_2026-08-17_12-37-37"
  folder: string; // e.g. "SavedClips/2026-08-17_12-48-22"
  timestampStr: string; // "2026-08-17 12:37:37"
  timestampRaw: string; // "2026-08-17_12-37-37"
  cams: Partial<Record<CameraKey, File>>;
  camHandles?: Partial<Record<CameraKey, FileSystemFileHandle>>;
  durationSec: number;
  totalFrames: number;
}

export interface FolderGroup {
  folderName: string;
  clips: ClipItem[];
}

export interface FolderDisplayInfo {
  type: 'recent' | 'saved' | 'sentry' | 'default';
  displayTitle: string;
  color: string;
}

/**
 * iOS Safari / WebKit 및 모바일 브라우저에서 메인 스레드 멈춤(Freezing/Watchdog Kill)을 방지하고
 * DOM 업데이트(진행도 바, 텍스트)를 화면에 즉각 페인트할 수 있도록 1프레임을 양보하는 헬퍼
 */
export const yieldToCompositor = (): Promise<void> => {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    return new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        setTimeout(resolve, 0);
      });
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
};

export const formatFolderGroup = (folderName: string, clips?: ClipItem[]): FolderDisplayInfo => {
  const normalized = folderName.replace(/\\/g, '/');

  // Extract date/time pattern (e.g. 2026-10-06_09-43-38 or 2026-10-06-09-43-38)
  const dtMatch = normalized.match(/(\d{4}-\d{2}-\d{2})[_-](\d{2})[-:](\d{2})[-:](\d{2})/);
  let dateTimeStr = '';
  if (dtMatch) {
    dateTimeStr = `${dtMatch[1]} ${dtMatch[2]}:${dtMatch[3]}:${dtMatch[4]}`;
  } else if (clips && clips.length > 0 && clips[0].timestampStr) {
    dateTimeStr = clips[0].timestampStr;
  }

  // 1. RecentClips -> 최근클립 - YYYY-MM-DD HH:MM ~ HH:MM (N분) (녹색)
  if (
    /RecentClips|Recent/i.test(normalized) ||
    (!/SentryClips|Sentry|SavedClips|Saved/i.test(normalized) && normalized.includes('TeslaCam'))
  ) {
    let title = i18n.t('folder_recent');
    if (clips && clips.length > 0) {
      const first = clips[0];
      const last = clips[clips.length - 1];
      const startParts = first.timestampRaw.split('_');
      if (startParts.length === 2) {
        const dateStr = startParts[0];
        const startHM = startParts[1].substring(0, 5).replace('-', ':');

        // End time = last clip start + 60s
        const lastParts = last.timestampRaw.split('_');
        let endHM = startHM;
        if (lastParts.length === 2) {
          const [ly, lm, ld] = lastParts[0].split('-').map(Number);
          const [lhh, lmm, lss] = lastParts[1].split('-').map(Number);
          const endDate = new Date(ly, lm - 1, ld, lhh, lmm, lss + 60);
          const ehh = String(endDate.getHours()).padStart(2, '0');
          const emm = String(endDate.getMinutes()).padStart(2, '0');
          endHM = `${ehh}:${emm}`;
        }

        const minCount = clips.length;
        const minUnit = i18n.t('unit_min');
        title = `${i18n.t('folder_recent')} - ${dateStr} ${startHM} ~ ${endHM} (${minCount}${minUnit})`;
      }
    }
    return {
      type: 'recent',
      displayTitle: title,
      color: '#3fb950',
    };
  }

  // 2. SentryClips -> 센트리 클립 - 날짜시간 (빨간색)
  if (/SentryClips|Sentry/i.test(normalized)) {
    const title = dateTimeStr
      ? `${i18n.t('folder_sentry')} - ${dateTimeStr}`
      : i18n.t('folder_sentry');
    return {
      type: 'sentry',
      displayTitle: title,
      color: '#f85149',
    };
  }

  // 3. SavedClips -> 저장된 클립 - 날짜시간 (흰색)
  if (/SavedClips|Saved/i.test(normalized)) {
    const title = dateTimeStr
      ? `${i18n.t('folder_saved')} - ${dateTimeStr}`
      : i18n.t('folder_saved');
    return {
      type: 'saved',
      displayTitle: title,
      color: '#ffffff',
    };
  }

  // Fallback: If folder name has date/time pattern
  if (dateTimeStr) {
    return {
      type: 'saved',
      displayTitle: `${i18n.t('folder_saved')} - ${dateTimeStr}`,
      color: '#ffffff',
    };
  }

  // Default fallback
  const baseName = normalized.split('/').pop() || folderName;
  return {
    type: 'default',
    displayTitle: baseName,
    color: '#c9d1d9',
  };
};

type RelativePathFile = File & { _relativePath?: string };

export interface ScannedFileItem {
  name: string;
  relativePath: string;
  file?: File;
  handle?: FileSystemFileHandle;
}

export const CAM_REGEX =
  /(\d{4}-\d{2}-\d{2}[_-]\d{2}[-:]?\d{2}[-:]?\d{2})-(front|back|left_repeater|right_repeater|left_pillar|right_pillar)(?: \(\d+\))?\.mp4$/i;

export const isTeslaCamVideo = (filename: string): boolean => {
  return CAM_REGEX.test(filename);
};

export const getClipFile = async (clip: ClipItem, camKey: CameraKey): Promise<File | null> => {
  if (clip.cams[camKey]) {
    return clip.cams[camKey]!;
  }
  if (clip.camHandles && clip.camHandles[camKey]) {
    try {
      const file = await clip.camHandles[camKey]!.getFile();
      const entryPath = `${clip.folder}/${file.name}`;
      try {
        Object.defineProperty(file, 'webkitRelativePath', {
          value: entryPath,
          writable: false,
          configurable: true,
        });
      } catch {
        (file as RelativePathFile)._relativePath = entryPath;
      }
      clip.cams[camKey] = file;
      return file;
    } catch (err) {
      console.warn(`[Scanner] Failed to resolve File handle for ${clip.id} ${camKey}:`, err);
      return null;
    }
  }
  return null;
};

export const ensureClipFiles = async (
  clip: ClipItem,
  keys: readonly CameraKey[] = [
    'front',
    'back',
    'left_repeater',
    'right_repeater',
    'left_pillar',
    'right_pillar',
  ],
): Promise<Partial<Record<CameraKey, File>>> => {
  await Promise.all(
    keys.map(async (k) => {
      if (!clip.cams[k] && clip.camHandles?.[k]) {
        await getClipFile(clip, k);
      }
    }),
  );
  return clip.cams;
};

export const parseTimestampSec = (timestampRaw: string): number => {
  const parts = timestampRaw.split('_');
  if (parts.length === 2) {
    const [y, m, d] = parts[0].split('-').map(Number);
    const [hh, mm, ss] = parts[1].replace(/:/g, '-').split('-').map(Number);
    return Math.floor(new Date(y, m - 1, d, hh, mm, ss).getTime() / 1000);
  }
  return 0;
};

export const splitSessionInto10MinChunks = (session: ClipItem[]): ClipItem[][] => {
  const chunks: ClipItem[][] = [];
  const n = session.length;
  if (n <= 12) {
    // 10개 이하거나, 10개 초과라도 남은 짜투리가 1~2개(즉 총 11~12개)이면 단일 클립으로 유지
    return [session];
  }

  let start = 0;
  while (start < n) {
    const remaining = n - start;
    if (remaining <= 12) {
      chunks.push(session.slice(start));
      break;
    } else {
      chunks.push(session.slice(start, start + 10));
      start += 10;
    }
  }
  return chunks;
};

export const groupFilesIntoClips = async (
  files: ArrayLike<File | ScannedFileItem>,
  onProgress?: (processed: number, total: number, clipCount: number) => void,
  onEncryptedDetected?: () => void,
): Promise<FolderGroup[]> => {
  const mapByFolderAndTimestamp = new Map<
    string,
    {
      folder: string;
      timestampRaw: string;
      cams: Partial<Record<CameraKey, File>>;
      camHandles?: Partial<Record<CameraKey, FileSystemFileHandle>>;
    }
  >();

  const total = files.length;
  let deadline = performance.now() + 6;

  for (let i = 0; i < total; i++) {
    if (i > 0 && i % 32 === 0 && performance.now() >= deadline) {
      onProgress?.(i, total, mapByFolderAndTimestamp.size);
      await yieldToCompositor();
      deadline = performance.now() + 6;
    }
    const item = files[i];
    if (!item) continue;

    const isRealFile = item instanceof File || ('size' in item && 'slice' in item);
    const fileObj = isRealFile ? (item as File) : (item as ScannedFileItem).file;
    const handleObj = !isRealFile ? (item as ScannedFileItem).handle : undefined;
    const relPath =
      (fileObj as RelativePathFile | undefined)?._relativePath ||
      fileObj?.webkitRelativePath ||
      (item as ScannedFileItem).relativePath ||
      item.name ||
      '';

    // 테슬라 블랙박스 암호화 디렉토리(EncryptedClips) 감지 시 제외 및 콜백 호출
    if (/EncryptedClips/i.test(relPath)) {
      onEncryptedDetected?.();
      continue;
    }

    const match = relPath.match(CAM_REGEX);
    if (match) {
      const timestampRaw = match[1].replace(
        /^(\d{4}-\d{2}-\d{2})[-_](\d{2}[-:]?\d{2}[-:]?\d{2})$/,
        '$1_$2',
      );
      const camKey = match[2].toLowerCase() as CameraKey;

      // Determine folder from relative path
      const pathParts = relPath.split(/[/\\]/);
      let folder = 'TeslaCam';
      if (pathParts.length >= 3) {
        folder = pathParts.slice(0, -1).join('/');
      } else if (pathParts.length === 2) {
        folder = pathParts[0];
      }

      const groupKey = `${folder}/${timestampRaw}`;
      if (!mapByFolderAndTimestamp.has(groupKey)) {
        mapByFolderAndTimestamp.set(groupKey, {
          folder,
          timestampRaw,
          cams: {},
          camHandles: {},
        });
      }

      const groupEntry = mapByFolderAndTimestamp.get(groupKey)!;
      if (fileObj) {
        groupEntry.cams[camKey] = fileObj;
      }
      if (handleObj) {
        if (!groupEntry.camHandles) groupEntry.camHandles = {};
        groupEntry.camHandles[camKey] = handleObj;
      }
    }
  }
  onProgress?.(total, total, mapByFolderAndTimestamp.size);

  // Group into FolderGroups
  const folderMap = new Map<string, ClipItem[]>();

  for (const [groupKey, info] of mapByFolderAndTimestamp.entries()) {
    const parts = info.timestampRaw.split('_');
    const formattedTime =
      parts.length === 2 ? `${parts[0]} ${parts[1].replace(/-/g, ':')}` : info.timestampRaw;

    const clipItem: ClipItem = {
      id: groupKey,
      safeId: groupKey.replace(/[^a-zA-Z0-9_-]/g, '_'),
      folder: info.folder,
      timestampStr: formattedTime,
      timestampRaw: info.timestampRaw,
      cams: info.cams,
      camHandles: info.camHandles,
      durationSec: 60.0, // default 1 min
      totalFrames: 2160, // default 36fps * 60s
    };

    if (!folderMap.has(info.folder)) {
      folderMap.set(info.folder, []);
    }
    folderMap.get(info.folder)!.push(clipItem);
  }

  const result: FolderGroup[] = [];
  for (const [folderName, clips] of folderMap.entries()) {
    clips.sort((a, b) =>
      a.timestampRaw < b.timestampRaw ? -1 : a.timestampRaw > b.timestampRaw ? 1 : 0,
    );

    const isRecentFolder = /RecentClips|Recent/i.test(folderName);
    const isEventFolder = /SavedClips\/[\d_-]+|SentryClips\/[\d_-]+/i.test(folderName);
    const shouldSplit = isRecentFolder || !isEventFolder;

    if (!shouldSplit) {
      result.push({
        folderName,
        clips,
      });
      continue;
    }

    // 1단계: 주행 세션 분리 (3분 Gap 기준: gap >= 180초)
    const sessions: ClipItem[][] = [];
    let currentSession: ClipItem[] = [];

    for (const clip of clips) {
      if (currentSession.length === 0) {
        currentSession.push(clip);
      } else {
        const prevClip = currentSession[currentSession.length - 1];
        const prevSec = parseTimestampSec(prevClip.timestampRaw);
        const currSec = parseTimestampSec(clip.timestampRaw);
        const gap = currSec - prevSec;
        if (gap >= 180) {
          sessions.push(currentSession);
          currentSession = [clip];
        } else {
          currentSession.push(clip);
        }
      }
    }
    if (currentSession.length > 0) {
      sessions.push(currentSession);
    }

    // 2단계: 연속 주행 10분 단위 분할 (짜투리 < 3개는 직전 클립에 합침)
    const baseFolderName = isRecentFolder
      ? folderName.includes('/')
        ? folderName
        : `TeslaCam/${folderName}`
      : folderName === 'TeslaCam'
        ? 'TeslaCam/RecentClips'
        : folderName;

    for (const session of sessions) {
      const chunks = splitSessionInto10MinChunks(session);
      for (const chunk of chunks) {
        const firstClip = chunk[0];
        const lastClip = chunk[chunk.length - 1];
        const groupFolderName = `${baseFolderName}/${firstClip.timestampRaw}_${lastClip.timestampRaw}`;

        // 각 클립의 folder, id, safeId 갱신
        for (const clip of chunk) {
          clip.folder = groupFolderName;
          clip.id = `${groupFolderName}/${clip.timestampRaw}`;
          clip.safeId = clip.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        }

        result.push({
          folderName: groupFolderName,
          clips: chunk,
        });
      }
    }
  }

  result.sort((a, b) => a.folderName.localeCompare(b.folderName));
  return result;
};

export const scanFileSystemDirectory = async (
  dirHandle: FileSystemDirectoryHandle,
  onProgress?: (scannedFiles: number, scannedDirs: number) => void,
  onEncryptedDetected?: () => void,
): Promise<ScannedFileItem[]> => {
  const items: ScannedFileItem[] = [];
  let scannedDirs = 0;
  let deadline = performance.now() + 6;

  const traverse = async (handle: FileSystemDirectoryHandle, currentPath: string) => {
    if (/EncryptedClips/i.test(handle.name) || /EncryptedClips/i.test(currentPath)) {
      onEncryptedDetected?.();
      return;
    }

    scannedDirs++;
    const entries: (FileSystemFileHandle | FileSystemDirectoryHandle)[] = [];
    try {
      for await (const entry of handle.values()) {
        entries.push(entry);
      }
    } catch (err) {
      console.warn(`[Scanner] Cannot read directory ${currentPath || handle.name}:`, err);
      return;
    }

    // Filter candidate video files without calling getFile()!
    const fileEntries = entries.filter((e) => e.kind === 'file' && isTeslaCamVideo(e.name));
    // Exclude Windows / OS system and hidden folders, and detect/skip EncryptedClips
    const dirEntries = entries.filter((e) => {
      if (e.kind !== 'directory') return false;
      if (/EncryptedClips/i.test(e.name)) {
        onEncryptedDetected?.();
        return false;
      }
      return (
        !e.name.startsWith('$') &&
        !e.name.startsWith('.') &&
        e.name !== 'System Volume Information' &&
        e.name !== 'found.000' &&
        e.name !== 'Recovery'
      );
    });

    for (const entry of fileEntries) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      items.push({
        name: entry.name,
        relativePath: entryPath,
        handle: entry as FileSystemFileHandle,
      });
    }

    if (performance.now() >= deadline) {
      onProgress?.(items.length, scannedDirs);
      await yieldToCompositor();
      deadline = performance.now() + 6;
    }

    for (const dirEntry of dirEntries) {
      const dirPath = currentPath ? `${currentPath}/${dirEntry.name}` : dirEntry.name;
      await traverse(dirEntry as FileSystemDirectoryHandle, dirPath);
    }
  };

  const rootPath =
    dirHandle.name && !dirHandle.name.includes(':') && dirHandle.name !== '/' ? dirHandle.name : '';
  await traverse(dirHandle, rootPath);
  onProgress?.(items.length, scannedDirs);
  return items;
};
