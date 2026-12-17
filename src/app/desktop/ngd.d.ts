export {};

declare global {
  interface NgdPickedImage {
    canceled: boolean;
    name?: string;
    base64?: string;
    mime?: string;
  }

  interface NgdBridge {
    isDesktop: true;
    platform: string;
    /** Native save dialog; returns true when written. */
    saveTextFile(defaultName: string, content: string): Promise<boolean>;
    /** Open a data directory / log file / env file in Finder. */
    openPath(kind: "data" | "logs" | "avatars" | "backgrounds" | "scenes" | "env"): Promise<void>;
    /** Pick an image starting in the app's data/avatars directory (orphan-portrait recovery). */
    pickAvatarFromDataDir(): Promise<NgdPickedImage>;
    /** Write a built-in provider Key into env.local and restart the local backend. */
    saveBuiltinKey(envName: string, value: string): Promise<{ ok: boolean; error?: string }>;
    onCommand(cb: (cmd: string) => void): () => void;
  }

  interface Window {
    ngd?: NgdBridge;
  }
}
