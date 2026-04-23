declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      readonly tab?: tabs.Tab;
    }

    const id: string;
    function getURL(path: string): string;
    function sendMessage<TResponse = unknown>(message: unknown): Promise<TResponse>;
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  }

  namespace storage {
    interface StorageArea {
      get(
        keys?: string | string[] | Record<string, unknown> | null,
      ): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    }

    interface StorageChange {
      readonly oldValue?: unknown;
      readonly newValue?: unknown;
    }

    const local: StorageArea;
    const onChanged: {
      addListener(
        callback: (
          changes: Record<string, StorageChange>,
          areaName: 'local' | 'sync' | 'managed' | 'session',
        ) => void,
      ): void;
    };
  }

  namespace tabs {
    interface Tab {
      readonly id?: number;
      readonly pendingUrl?: string;
      readonly url?: string;
    }

    function query(queryInfo: {
      readonly active?: boolean;
      readonly currentWindow?: boolean;
    }): Promise<Tab[]>;
    function sendMessage<TResponse = unknown>(tabId: number, message: unknown): Promise<TResponse>;
  }
}

declare module '*?url' {
  const url: string;
  export default url;
}
