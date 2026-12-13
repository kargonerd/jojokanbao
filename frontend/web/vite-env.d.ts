/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_RELEASE_CHANNEL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string;
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_PROXY_PATH?: string;
  readonly VITE_CONTENT_CDN_BASE?: string;
  readonly VITE_RELEASE_CDN_BASE?: string;
  readonly VITE_AGENT_API_BASE?: string;
  readonly VITE_READER_API_BASE?: string;
  readonly VITE_ARCHIVE_SEARCH_DATASETS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
