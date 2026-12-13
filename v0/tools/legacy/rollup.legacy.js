import commonjs from 'rollup-plugin-commonjs'
import nodeResolve from 'rollup-plugin-node-resolve'
import babel from 'rollup-plugin-babel'

export default {
  input: 'tools/legacy/vectors-entry.js',
  output: {
    format: 'cjs',
    file: '../validation/legacy-vectors/legacy-vectors.cjs'
  },
  plugins: [
    nodeResolve(),
    commonjs({ include: ['node_modules/**'] }),
    babel({
      babelrc: false,
      plugins: ['transform-exponentiation-operator', 'transform-object-rest-spread', 'external-helpers'],
      presets: [['env', { modules: false }]],
      exclude: 'node_modules/**'
    })
  ]
}
