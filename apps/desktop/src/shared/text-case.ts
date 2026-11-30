/** The phrase with its first letter in upper case, to start a sentence ("A terminálban …", "In the terminal …"). */
export function capitalized(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1)
}
