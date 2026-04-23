declare namespace chrome {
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
  }
}
