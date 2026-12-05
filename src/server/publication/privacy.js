const patterns = [
  /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i,
  /(?<!\d)\d{6}[-\s]?\d{7}(?!\d)/,
  /(?<!\d)(?:\+82[-\s]?(?:\(0\))?|0)\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}(?!\d)/,
  /https?:\/\//i
]

export const hasContactDetails = text => patterns.some(pattern => pattern.test(text))
