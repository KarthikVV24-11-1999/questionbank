/**
 * Pairs of questions a reviewer would call copies of one another, and pairs of the same subject that are not, each written as a stem and its options. The cut-off below which a
 * question is not offered as a likely copy is chosen from where these two kinds fall (DEC-M8-46), so the numbers can be read next to the pairs that gave them.
 */
export type Pair = readonly [string, string];

const q = (stem: string, ...options: string[]): string => [stem, ...options].join('\n');

export const COPIES: readonly (readonly [string, Pair])[] = [
  ['a typo', [q('A block slides down a frictionless ramp. What is its acceleration?', 'g', 'g sin θ', 'g cos θ', 'zero'), q('A block slides down a frictionles ramp. What is its acceleration?', 'g', 'g sin θ', 'g cos θ', 'zero')]],
  ['reworded a little', [q('A block slides down a frictionless ramp. What is its acceleration?', 'g', 'g sin θ', 'g cos θ', 'zero'), q('A block slides down a smooth ramp: what is its acceleration?', 'g', 'g sin θ', 'g cos θ', 'zero')]],
  ['options reordered', [q('Which quantity is conserved in an elastic collision?', 'kinetic energy only', 'momentum only', 'both momentum and kinetic energy', 'neither'), q('Which quantity is conserved in an elastic collision?', 'neither', 'both momentum and kinetic energy', 'momentum only', 'kinetic energy only')]],
  ['a word changed', [q('The SI unit of electric field is', 'N/C', 'C/N', 'J/C', 'N m'), q('The SI unit of the electric field is', 'N/C', 'C/N', 'J/C', 'N m')]],
  ['a sentence added', [q('Calculate the pH of a 0.01 M solution of hydrochloric acid.', '1', '2', '3', '12'), q('Calculate the pH of a 0.01 M solution of hydrochloric acid at 25 °C.', '1', '2', '3', '12')]],
  ['punctuation and case', [q('What is the hybridisation of carbon in methane?', 'sp', 'sp2', 'sp3', 'sp3d'), q('what is the hybridization of carbon in methane', 'sp', 'sp2', 'sp3', 'sp3d')]],
  ['same question, other words', [q('A particle moves in a circle of radius r at constant speed v. What is its acceleration?', 'v²/r towards the centre', 'v²/r along the tangent', 'zero', 'v/r'), q('A particle moves in a circle of radius r with constant speed v. Find the magnitude and direction of its acceleration.', 'v²/r towards the centre', 'v²/r along the tangent', 'zero', 'v/r')]],
  ['a number question reworded', [q('A stone falls from rest for 2 seconds. Taking g as 9.8 m/s², how fast is it moving?'), q('A stone is dropped from rest and falls for 2 seconds. Taking g as 9.8 m/s², how fast is it moving then?')]],
  ['an option reworded', [q('Which of these is an alkali metal?', 'sodium', 'calcium', 'aluminium', 'iron'), q('Which of these is an alkali metal?', 'sodium', 'calcium', 'aluminum', 'iron')]],
  ['a clause moved', [q('The focal length of a convex lens is 20 cm. What is its power in dioptres?', '5', '0.5', '2', '50'), q('What is the power in dioptres of a convex lens whose focal length is 20 cm?', '5', '0.5', '2', '50')]],
];

export const NOT_COPIES: readonly (readonly [string, Pair])[] = [
  ['moss and trains', [q('Which of these is a bryophyte?', 'moss', 'fern', 'pine', 'rose'), q('A train of mass 500 tonnes accelerates uniformly from rest. Which quantity is constant?', 'its momentum', 'its acceleration', 'its kinetic energy', 'its speed')]],
  ['moss and planets', [q('Which of these is a bryophyte?', 'moss', 'fern', 'pine', 'rose'), q('Which planet takes the longest to orbit the sun?', 'Mercury', 'Earth', 'Mars', 'Neptune')]],
  ['two mechanics, different', [q('A block slides down a frictionless ramp. What is its acceleration?', 'g', 'g sin θ', 'g cos θ', 'zero'), q('A car brakes uniformly to rest. Which graph of its speed against time is a straight line?', 'a falling line', 'a rising line', 'a horizontal line', 'a parabola')]],
  ['two kinematics, different', [q('A stone falls from rest for 2 seconds. How fast is it moving?'), q('A ball is thrown up at 20 m/s. How high does it rise?')]],
  ['two acids, different', [q('Calculate the pH of a 0.01 M solution of hydrochloric acid.', '1', '2', '3', '12'), q('Which of these is the strongest acid?', 'acetic acid', 'carbonic acid', 'perchloric acid', 'citric acid')]],
  ['two circle questions', [q('A particle moves in a circle of radius r at constant speed v. What is its acceleration?', 'v²/r towards the centre', 'v²/r along the tangent', 'zero', 'v/r'), q('A particle moves in a circle of radius r. What is the distance it covers in one full revolution?', '2πr', 'πr', 'zero', 'πr²')]],
  ['two optics', [q('The focal length of a convex lens is 20 cm. What is its power in dioptres?', '5', '0.5', '2', '50'), q('Which colour of light bends most on passing through a glass prism?', 'red', 'yellow', 'green', 'violet')]],
  ['two chemistry', [q('What is the hybridisation of carbon in methane?', 'sp', 'sp2', 'sp3', 'sp3d'), q('What is the shape of the ammonia molecule?', 'linear', 'pyramidal', 'tetrahedral', 'planar')]],
  ['same options only', [q('Which of these is an alkali metal?', 'sodium', 'calcium', 'aluminium', 'iron'), q('Which of these is the lightest metal here?', 'sodium', 'calcium', 'aluminium', 'iron')]],
  ['same stem start, other question', [q('A block of mass 2 kg is pulled on a rough table. What is the friction?', '2 N', '4 N', '10 N', 'cannot be said'), q('A block of mass 2 kg is lifted through 3 m. How much work is done on it?', '6 J', '12 J', '60 J', '0 J')]],
  ['two electricity', [q('The SI unit of electric field is', 'N/C', 'C/N', 'J/C', 'N m'), q('The SI unit of electric potential is', 'volt', 'ampere', 'ohm', 'tesla')]],
  ['two biology', [q('Which organelle makes most of a cell\'s energy?', 'mitochondrion', 'ribosome', 'nucleus', 'Golgi body'), q('Which organelle makes proteins?', 'mitochondrion', 'ribosome', 'nucleus', 'Golgi body')]],
];
