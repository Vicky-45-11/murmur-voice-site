import { useCallback, useEffect, useState } from 'react';
import { readStored, writeStored } from '../lib/hooks';

export type MicPermission = 'granted' | 'denied' | 'prompt' | 'unknown';

export interface AudioInput {
  deviceId: string;
  label: string;
}

/**
 * Microphone permission and input devices, read from the browser.
 * Device labels are only revealed after permission has been granted once.
 */
export function useMicrophone() {
  const [permission, setPermission] = useState<MicPermission>('unknown');
  const [devices, setDevices] = useState<AudioInput[]>([]);
  const [deviceId, setDeviceIdState] = useState<string>(() => readStored('murmur.mic', ''));
  const supported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    const inputs = all
      .filter((d) => d.kind === 'audioinput')
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
    setDevices(inputs);
    return inputs;
  }, []);

  useEffect(() => {
    let status: PermissionStatus | null = null;
    const update = () => status && setPermission(status.state as MicPermission);
    navigator.permissions
      ?.query({ name: 'microphone' as PermissionName })
      .then((s) => {
        status = s;
        update();
        s.addEventListener('change', update);
      })
      .catch(() => setPermission('unknown'));
    refreshDevices();
    const media = navigator.mediaDevices;
    media?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      status?.removeEventListener('change', update);
      media?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [refreshDevices]);

  const setDeviceId = useCallback((id: string) => {
    setDeviceIdState(id);
    writeStored('murmur.mic', id);
  }, []);

  /** Ask for access once, so device names become visible. Releases the mic straight away. */
  const requestAccess = useCallback(async () => {
    if (!supported) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setPermission('granted');
      await refreshDevices();
      return true;
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') setPermission('denied');
      return false;
    }
  }, [refreshDevices, supported]);

  // A remembered device that has been unplugged falls back to the default.
  const selected = devices.find((d) => d.deviceId === deviceId) ? deviceId : '';

  return { supported, permission, devices, deviceId: selected, setDeviceId, requestAccess, refreshDevices };
}

/** Audio constraints for the chosen input. */
export function audioConstraints(deviceId: string): MediaTrackConstraints {
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
}
