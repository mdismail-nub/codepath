/**
 * Supported judge languages. Adding a language is a one-entry change here
 * (plus the matching entry in the serverless judge function
 * `api/judge/run.ts`, which keeps its own copy because Vercel functions
 * cannot import from src/).
 *
 * Judge0 language ids were verified live against https://ce.judge0.com/languages
 * on 2026-12-02: C++ (GCC 9.2.0) = 54, Python (3.8.1) = 71,
 * Java (JDK 17.0.6) = 91.
 */
export interface JudgeLanguage {
  /** Stable key sent to the judge function. */
  key: string
  /** Judge0 language id. */
  judge0Id: number
  /** Display name in the language selector. */
  name: string
  /** Monaco Editor language id for syntax highlighting. */
  monacoLanguage: string
  /** File extension used when showing/downloading code. */
  extension: string
  /** Starter code loaded into an empty editor. */
  starter: string
}

export const LANGUAGES: JudgeLanguage[] = [
  {
    key: 'cpp17',
    judge0Id: 54,
    name: 'C++17',
    monacoLanguage: 'cpp',
    extension: 'cpp',
    starter: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    // Write your solution here.

    return 0;
}
`,
  },
  {
    key: 'python3',
    judge0Id: 71,
    name: 'Python 3',
    monacoLanguage: 'python',
    extension: 'py',
    starter: `import sys


def solve() -> None:
    data = sys.stdin.read().strip().split()
    if not data:
        return
    # Write your solution here.


if __name__ == "__main__":
    solve()
`,
  },
  {
    key: 'java17',
    judge0Id: 91,
    name: 'Java 17',
    monacoLanguage: 'java',
    extension: 'java',
    starter: `import java.util.*;

public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        // Write your solution here.
        sc.close();
    }
}
`,
  },
]

export function getLanguage(key: string): JudgeLanguage {
  return LANGUAGES.find((l) => l.key === key) ?? LANGUAGES[0]
}

export const DEFAULT_LANGUAGE_KEY = 'cpp17'
