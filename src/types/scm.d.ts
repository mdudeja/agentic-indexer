/** Query files are imported as text (`import q from './tags.scm' with { type: 'text' }`), so they are bundled with the code. */
declare module '*.scm' {
  const source: string
  export default source
}
