export const TEAM_ROSTERS = {
  IND: {
    code: 'IND',
    name: 'India',
    batters: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Rishabh Pant',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Kuldeep Yadav',
      'Axar Patel',
    ],
  },
  AUS: {
    code: 'AUS',
    name: 'Australia',
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'Steve Smith',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: [
      'Mitchell Starc',
      'Josh Hazlewood',
      'Pat Cummins',
      'Adam Zampa',
      'Glenn Maxwell',
    ],
  },
};

export function getTeamRoster(teamCode) {
  return (
    TEAM_ROSTERS[teamCode] ?? {
      code: teamCode,
      name: teamCode,
      batters: Array.from({ length: 11 }, (_, i) => `${teamCode} Batter ${i + 1}`),
      bowlers: Array.from({ length: 5 }, (_, i) => `${teamCode} Bowler ${i + 1}`),
    }
  );
}
