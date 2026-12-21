module.exports = function babelConfig(api) {
  const production = api.env('production');
  return {
    presets: ['babel-preset-expo'],
    plugins: production ? ['transform-remove-console'] : [],
  };
};
