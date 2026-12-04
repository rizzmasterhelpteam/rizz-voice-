const config = {
  appId: 'com.rizzmaster.voice',
  appName: 'Rizz Voice',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#111113',
    allowMixedContent: false,
  },
  plugins: {
    Keyboard: {
      resize: 'body',
      style: 'DARK',
      resizeOnFullScreen: true,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#111113',
    },
  },
};

export default config;
