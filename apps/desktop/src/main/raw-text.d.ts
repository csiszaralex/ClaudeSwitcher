/** Vite's `?raw` import: the file's text, bundled into the build (the built-in languages, `main/languages.ts`). */
declare module '*.yml?raw' {
  const text: string
  export default text
}
