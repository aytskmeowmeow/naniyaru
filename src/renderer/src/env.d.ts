import type { NaniyaruApi } from '../../shared/ipc';

declare global {
  interface Window {
    naniyaru: NaniyaruApi;
  }
}

export {};
