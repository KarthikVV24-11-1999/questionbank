/**
 * The expressions that JEE and NEET papers use, as a teacher types them. One list, read by the renderer's tests, by the question text package's check and by the server's
 * check, so that what the page draws, what a student's app draws and what the server accepts cannot drift apart. Each one must draw; the comment says what a student reads.
 */
export const MATH_IN_USE: readonly string[] = [
  String.raw`30^\circ`, String.raw`x \le 5`, String.raw`x \ge 5`, String.raw`\dfrac{1}{2}mv^2`, String.raw`\hat{i} + \hat{j}`, String.raw`\bar{z}`, String.raw`\dot{x}`, String.raw`\ddot{x}`,
  String.raw`\overrightarrow{AB}`, String.raw`\varepsilon_0`, String.raw`\text{if } x > 0`, String.raw`\mathrm{kg}`, String.raw`9.8\ \mathrm{m/s^2}`, String.raw`\binom{n}{r}`, String.raw`A \cup B`,
  String.raw`A \cap B`, String.raw`x \in A`, String.raw`\mathbb{R}`, String.raw`p \Rightarrow q`, String.raw`1, 2, \ldots, n`, String.raw`\angle ABC`, String.raw`\triangle ABC`, String.raw`AB \perp CD`,
  String.raw`F \propto x`, String.raw`50\%`, String.raw`a \quad b`, String.raw`\displaystyle \int_0^1 x\,dx`,
  String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`, String.raw`\begin{vmatrix} a & b \\ c & d \end{vmatrix}`, String.raw`f(x) = \begin{cases} x & x > 0 \\ 0 & x \le 0 \end{cases}`,
  String.raw`\begin{bmatrix} 1 \\ 2 \end{bmatrix}`,
  // the same families
  String.raw`\int_0^\infty e^{-x}\,dx`, String.raw`\sum_{k=1}^{n} k`, String.raw`\prod_{i=1}^{n} i`, String.raw`\lim_{x \to 0} \frac{\sin x}{x}`, String.raw`\sqrt[3]{x}`, String.raw`\sqrt{b^2 - 4ac}`,
  String.raw`\left( \frac{a}{b} \right)^2`, String.raw`\left[ x \right]`, String.raw`\left| x \right|`, String.raw`\vec{F} = m\vec{a}`, String.raw`\mathbf{F}`, String.raw`\mathcal{L}`, String.raw`\oint \vec{E} \cdot d\vec{l}`,
  String.raw`\nabla \times \vec{B}`, String.raw`\mu_0 \epsilon_0`, String.raw`\hbar \omega`, String.raw`\Delta x \ne 0`, String.raw`x \neq y`, String.raw`a \approx b`, String.raw`\therefore x = 2`,
  String.raw`\vec{a} \cdot \vec{b} = ab\cos\theta`, String.raw`\overline{AB}`, String.raw`\underline{x}`, String.raw`\xrightarrow{k} B`, String.raw`x' + f''(x)`, String.raw`\operatorname{sgn}(x)`,
  String.raw`\mathrm{d}x`, String.raw`10^{-19}\ \mathrm{C}`, String.raw`3 \times 10^8`, String.raw`\pm 1`, String.raw`\frac{\partial f}{\partial x}`, String.raw`A \subset B`, String.raw`A \setminus B`,
  String.raw`\forall x \exists y`, String.raw`\Leftrightarrow`, String.raw`\rightarrow`, String.raw`\mapsto`, String.raw`\cdots`, String.raw`\because`, String.raw`\mathbb{N} \subset \mathbb{Z} \subset \mathbb{Q}`,
  String.raw`x^{2} + y^{2} = r^{2}`, String.raw`\frac12`, String.raw`\begin{aligned} a &= b \\ c &= d \end{aligned}`, String.raw`\text{rate} = k[A]`,
];

export const CHEMISTRY_IN_USE: readonly string[] = [
  'CH3CH=CH2', 'HC#CH', String.raw`^{14}_{6}C`, 'A ->[heat] B', 'e-', '[Cu(NH3)4]^2+',
  // the same families
  'H2O', '2H2 + O2 -> 2H2O', 'Ca2+', 'SO4^2-', 'Fe^3+', 'OH-', 'NH4+', 'CH3-CH2-OH', 'CH3COOH', 'C6H12O6', 'CuSO4.5H2O', 'H2O(l)', 'NaCl(aq)', 'CO2(g)',
  'N2 + 3H2 <=> 2NH3', 'A ->[H2SO4][heat] B', 'A <-> B', String.raw`^{235}_{92}U`, String.raw`^{238}U`, '[Fe(CN)6]^4-', '[Ag(NH3)2]+', 'Ca(OH)2', 'Al2(SO4)3', 'CH2=CH-CH3', 'CH3-C#C-CH3',
  '1/2O2', 'Mn^{2+}', 'MnO4-', 'Cr2O7^2-', 'H+ + OH- -> H2O', 'Zn -> Zn^2+ + 2e-', 'C2H5OH', 'CH3CHO', 'CH3COCH3', 'HCl', 'Na+ + Cl-',
];

/** Things that must be refused, with the command they are refused for when it is a command. */
export const MATH_REFUSED: readonly (readonly [string, string | null])[] = [
  [String.raw`\foo`, String.raw`\foo`], [String.raw`\href{http://example.com}{x}`, String.raw`\href`], [String.raw`\url{http://example.com}`, String.raw`\url`], [String.raw`\includegraphics{a}`, String.raw`\includegraphics`],
  [String.raw`\input{a}`, String.raw`\input`], [String.raw`\def\a{b}\a`, String.raw`\def`], [String.raw`\color{red}x`, String.raw`\color`], [String.raw`\write18{ls}`, String.raw`\write`], [String.raw`\constructor`, String.raw`\constructor`],
  [String.raw`\frac{1}{2`, null], [String.raw`x^`, null], [String.raw`\begin{pmatrix} 1 \end{bmatrix}`, null], [String.raw`\left( x`, null], [String.raw`}`, null], [String.raw`a & b`, null], [String.raw`\begin{evil} x \end{evil}`, String.raw`\begin{evil}`],
  ['', null], ['x'.repeat(2001), null],
];
