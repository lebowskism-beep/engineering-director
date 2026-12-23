// Re-export the native module. On web, it will be resolved to OfflineSpeechModule.web.ts
// and on native platforms to OfflineSpeechModule.ts
export { default } from './src/OfflineSpeechModule';
export * from './src/OfflineSpeechModule.types';
