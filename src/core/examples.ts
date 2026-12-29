export interface Example {
  id: string;
  title: string;
  source: string;
}

export const EXAMPLES: readonly Example[] = [
  {
    id: 'fibonacci',
    title: 'Fibonacci',
    source: `// Two ways to compute Fibonacci numbers.

fn fib(n: int) -> int {
  if n < 2 { n } else { fib(n - 1) + fib(n - 2) }
}

fn fib_iter(n: int) -> int {
  var a = 0;
  var b = 1;
  for _ in 0..n {
    let next = a + b;
    a = b;
    b = next;
  }
  a
}

fn main() {
  for i in 0..15 {
    print(fib(i));
  }
  // The iterative version handles much larger inputs.
  print(fib_iter(40));
}
`,
  },
  {
    id: 'primes',
    title: 'Primes',
    source: `// Prints every prime below 100 using trial division.

fn is_prime(n: int) -> bool {
  if n < 2 { return false; }
  var d = 2;
  while d * d <= n {
    if n % d == 0 { return false; }
    d += 1;
  }
  true
}

fn main() {
  var count = 0;
  for n in 2..100 {
    if !is_prime(n) { continue; }
    print(n);
    count += 1;
  }
  print(count);
}
`,
  },
  {
    id: 'fizzbuzz',
    title: 'FizzBuzz',
    source: `// Kiwi has no strings, so words are written one character at a time.

fn say(word: int) {
  // 1 = Fizz, 2 = Buzz, 3 = FizzBuzz
  if word == 1 || word == 3 {
    putc('F'); putc('i'); putc('z'); putc('z');
  }
  if word == 2 || word == 3 {
    putc('B'); putc('u'); putc('z'); putc('z');
  }
  putc('\\n');
}

fn main() {
  for i in 1..=20 {
    let fizz = i % 3 == 0;
    let buzz = i % 5 == 0;
    if fizz && buzz { say(3); }
    else if fizz { say(1); }
    else if buzz { say(2); }
    else { print(i); }
  }
}
`,
  },
  {
    id: 'collatz',
    title: 'Collatz',
    source: `// Which starting number below 10000 has the longest Collatz chain?

fn steps(start: int) -> int {
  var n = start;
  var count = 0;
  while n != 1 {
    n = if n % 2 == 0 { n / 2 } else { 3 * n + 1 };
    count += 1;
  }
  count
}

fn main() {
  var best = 1;
  var longest = 0;
  for n in 1..10000 {
    let s = steps(n);
    if s > longest {
      longest = s;
      best = n;
    }
  }
  print(best);
  print(longest);
}
`,
  },
  {
    id: 'sieve',
    title: 'Prime sieve',
    source: `// Sieve of Eratosthenes over a bool array.

fn sieve(limit: int) -> [bool] {
  let composite = [false; limit];
  for n in 2..limit {
    // The second test also keeps \`n * n\` from overflowing.
    if composite[n] || n > limit / n { continue; }
    var m = n * n;
    while m < limit {
      composite[m] = true;
      m += n;
    }
  }
  composite
}

fn main() {
  let composite = sieve(100000);
  var count = 0;
  for n in 2..len(composite) {
    if !composite[n] { count += 1; }
  }
  print(count);
}
`,
  },
  {
    id: 'sorting',
    title: 'Sorting',
    source: `// Arrays are passed by reference, so quicksort works in place.

fn swap(a: [int], i: int, j: int) {
  let held = a[i];
  a[i] = a[j];
  a[j] = held;
}

fn quicksort(a: [int], low: int, high: int) {
  if low >= high { return; }
  let pivot = a[high];
  var split = low;
  for i in low..high {
    if a[i] < pivot {
      swap(a, i, split);
      split += 1;
    }
  }
  swap(a, split, high);
  quicksort(a, low, split - 1);
  quicksort(a, split + 1, high);
}

fn main() {
  let a = [0; 16];
  var seed = 7;
  for i in 0..len(a) {
    seed = (seed * 75 + 74) % 65537;
    a[i] = seed % 1000;
  }
  quicksort(a, 0, len(a) - 1);
  for i in 0..len(a) {
    print(a[i]);
  }
}
`,
  },
  {
    id: 'mandelbrot',
    title: 'Mandelbrot',
    source: `// ASCII Mandelbrot set, drawn with putc.

fn shade(iterations: int) -> int {
  if iterations >= 50 { '@' }
  else if iterations > 20 { '%' }
  else if iterations > 10 { '+' }
  else if iterations > 5 { '-' }
  else if iterations > 2 { '.' }
  else { ' ' }
}

fn escape_time(cr: float, ci: float) -> int {
  var x = 0.0;
  var y = 0.0;
  var i = 0;
  while i < 50 && x * x + y * y <= 4.0 {
    let xt = x * x - y * y + cr;
    y = 2.0 * x * y + ci;
    x = xt;
    i += 1;
  }
  i
}

fn main() {
  let width = 64;
  let height = 24;
  for row in 0..height {
    for col in 0..width {
      let cr = -2.2 + 3.2 * float(col) / float(width);
      let ci = -1.2 + 2.4 * float(row) / float(height);
      putc(shade(escape_time(cr, ci)));
    }
    putc('\\n');
  }
}
`,
  },
  {
    id: 'newton',
    title: 'Square roots',
    source: `// Newton's method versus the built-in sqrt.

fn newton_sqrt(x: float) -> float {
  var guess = x / 2.0;
  for _ in 0..20 {
    guess = (guess + x / guess) / 2.0;
  }
  guess
}

fn main() {
  for n in 1..=5 {
    let x = float(n * n + 1);
    print(newton_sqrt(x));
    print(sqrt(x));
    print(newton_sqrt(x) - sqrt(x) < 0.000001);
  }
}
`,
  },
  {
    id: 'gcd',
    title: 'GCD & powers',
    source: `// Euclid's algorithm and fast exponentiation.

fn gcd(a: int, b: int) -> int {
  if b == 0 { a } else { gcd(b, a % b) }
}

fn pow(base: int, exp: int) -> int {
  var result = 1;
  var b = base;
  var e = exp;
  while e > 0 {
    if e % 2 == 1 { result *= b; }
    b *= b;
    e /= 2;
  }
  result
}

fn main() {
  print(gcd(1071, 462));
  print(gcd(17, 5));
  for i in 0..=10 {
    print(pow(2, i));
  }
}
`,
  },
  {
    id: 'errors',
    title: 'Type errors',
    source: `// The checker keeps going after the first error.

fn area(w: int, h: int) -> int {
  w * h
}

fn main() {
  let total = 0;
  let ratio = 1.5;
  total = area(3, ratio);
  if total { print(totl); }
  print(area(2));
}
`,
  },
];
