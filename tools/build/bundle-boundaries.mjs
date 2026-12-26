// Verify esbuild's resolved input graph, including code reached through aliases and plugins.
export function bundleBoundaries(owner) {
  return {
    name: 'workspace-boundaries',
    setup(build) {
      build.initialOptions.metafile = true;
      build.onEnd(({ metafile }) => {
        if (!metafile) return;
        const errors = [];
        for (const raw of Object.keys(metafile.inputs)) {
          const file = raw.replaceAll('\\', '/');
          const wrongApp = file.startsWith('apps/') && !file.startsWith('apps/' + owner + '/');
          const testOrTool =
            /\.test\.[cm]?[jt]sx?$/.test(file) ||
            /^(test|tools|packages\/test-support)\//.test(file);
          const privileged =
            build.initialOptions.platform === 'browser' &&
            /^(packages\/(runtime|node-support)\/|packages\/git\/git-exec\.ts$)/.test(file);
          const privateClient =
            owner !== 'client' && owner !== 'web' && file.startsWith('packages/client/');
          if (wrongApp || testOrTool || privileged || privateClient)
            errors.push({ text: owner + ' bundle includes forbidden input ' + file });
        }
        return { errors };
      });
    },
  };
}
