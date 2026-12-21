import { defineConfig } from 'vite';

export function resolveManualChunk(id = '') {
  const normalized = String(id).replace(/\\/g, '/');
  if (normalized.includes('/node_modules/')) {
    if (normalized.includes('/pdfjs-dist/')) return 'vendor-pdf';
    if (normalized.includes('/mammoth/')) return 'vendor-docx';
    if (normalized.includes('/@mediapipe/')) return 'vendor-vision';
    if (normalized.includes('/lucide/')) return 'vendor-icons';
    if (normalized.includes('/canvas-confetti/')) return 'vendor-ui';
    return 'vendor-misc';
  }
  if (normalized.includes('/src/data/questionBank')) return 'question-bank';
  if (
    normalized.includes('/src/modules/activeInterview') ||
    normalized.includes('/src/modules/demoInterview') ||
    normalized.includes('/src/modules/faceAnalysisEngine') ||
    normalized.includes('/src/modules/speechEngine') ||
    normalized.includes('/src/modules/speechTranscriptNormalizer') ||
    normalized.includes('/src/modules/liveInterviewUI') ||
    normalized.includes('/src/modules/focusMonitor')
  ) {
    return 'interview-runtime';
  }
  if (
    normalized.includes('/src/modules/feedbackReport') ||
    normalized.includes('/src/modules/dashboardAnalytics') ||
    normalized.includes('/src/modules/dashboardData') ||
    normalized.includes('/src/modules/preparation') ||
    normalized.includes('/src/modules/myProgress')
  ) {
    return 'analytics-reports';
  }
  return undefined;
}

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        manualChunks: resolveManualChunk
      }
    }
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    watch: {
      ignored: [
        '**/.git/**',
        '**/backend/**',
        '**/docs/**',
        '**/dist/**',
        '**/tests/**',
        '**/*.db',
        '**/*.db-*',
        '**/*.sqlite*'
      ]
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true
      }
    }
  }
});
