import { rep } from './.rep.mjs';
rep('lib/types.ts', `  mergeLineAliasInOtherPartalPattern?: string;
}`, `  mergeLineAliasInOtherPartalPattern?: string;
  /** The length of this line defines a match variable of that name, usable by
   *  other parts that list it in \`used_match_variables\` (lib/matchVariables.ts). */
  definingMatchVariable?: string;
}`);
rep('lib/types.ts', `  circles?: Record<string, CircleDef>;
}`, `  circles?: Record<string, CircleDef>;
  /** Display title of the part. */
  name?: string;
  /** Part types this part is (e.g. ["collar"]) and types it can be combined
   *  with (→ "Add collar" above the plot). See lib/matchVariables.ts. */
  part_type?: string | string[];
  can_be_combined_with_types?: string | string[];
  can_be_combined_with_part_types?: string | string[];
  /** Match variables this part needs; it is rendered only if loaded parts
   *  define all of them. */
  used_match_variables?: string | string[];
}`);
