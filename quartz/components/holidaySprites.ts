/** Pixel art at a position on the pond's grid. A space is an empty pixel. */
export type Sprite = Readonly<{ x: number; y: number; rows: readonly string[] }>

/** The CSS class that colors each character of a sprite. */
export const SPRITE_CLASSES = {
  "#": "pond-snow",
  "-": "pond-snow-shade",
  "=": "floe-ice",
  "*": "tree-star",
  o: "tree-foliage",
  x: "tree-shadow",
  t: "tree-trunk",
} as const

/** Traces the roofs, battlements, trees, and lawn. */
export const castleSnow: Sprite = {
  x: 17,
  y: 14,
  rows: [
    "                   ##",
    "                  #--#",
    "                 #-  -#",
    "                #-    -#",
    "           ##   -      -   ##",
    "          #--# #        # #--#",
    "         #-  -#-        -#-  -#",
    "        #-    -          -    -#",
    "        -                      -",
    "",
    "",
    "",
    "",
    "    ##",
    "    ####",
    "   #--#- #######         #######",
    "  ##  #  -------         -------#",
    "  ##  -         ########        -",
    "  #-            --------         ##",
    "  -                              ##",
    " #                               ###",
    " #                               --#",
    "##                                 ##",
    "#-                                 -#",
    "                                    -",
    "",
    "",
    "",
    "",
    "",
    "      ########       #",
    "    ##################################",
    "   #####--###########-#################",
    "  ##----  -------###- ##--####---###--##",
    " ###             ---  --  ----   ---  ##",
    " ##-                                  -#",
    " #-                                    -",
    " -",
  ],
}

/** Leaves the flowers and the front edge of the grass uncovered. */
export const islandSnow: Sprite = {
  x: 35,
  y: 85,
  rows: [
    "           #####",
    "       #########      #######",
    "     ############    ##########",
    "   ##############################",
    "  ############    ################",
    " ############     #################",
    " #############   ###################",
    "--####  ######## ###################",
    "  ##     ########################-#-",
    "  --     ######################-- -",
    "         ---###################",
    "            --#---##--##-------",
    "              -   --  --",
  ],
}

/** Traces the tops of the shrubs. */
export const shrubSnow: Sprite = {
  x: 78,
  y: 85,
  rows: [
    "                                    # ##",
    "                                   ##### #",
    "                                  #########",
    "                                 ######-####",
    "                                ###--#- ####",
    "                                ##-  -  --##",
    "                        ####### #-        --",
    "                      ###########",
    "                     ###########-",
    "             ###     ###-##--###",
    "           ######## ###- --  --#",
    "          ############-        -",
    "          ###########-",
    "         ##-----#--##",
    "    ### ###     -  --",
    "   #######-",
    "  ########",
    " #######--",
    "###-----",
    "##-",
    "#-",
    "#",
    "-",
  ],
}

/** At most half the height of the castle, which is 26 pixels tall. */
export const christmasTree: Sprite = {
  x: 59,
  y: 80,
  rows: [
    "     *",
    "    ***",
    "    oox",
    "   ooxx",
    "    oox",
    "   ooox",
    "  ooooxx",
    "   ooox",
    "  ooooxx",
    " ooooooxx",
    "     t",
  ],
}

/** Floes float clear of the water that the trout and goose cross. */
export const floes: readonly Sprite[] = [
  {
    x: 69,
    y: 60,
    rows: ["  #######", "############", "=##########=", " =========="],
  },
  {
    x: 97,
    y: 60,
    rows: [" #####", "########", "=######=", " ====="],
  },
  {
    x: 22,
    y: 76,
    rows: ["   ########", " #############", "##############", "==##########==", "  ==========="],
  },
  {
    x: 74,
    y: 92,
    rows: ["  #######", "##########", "=#########", "==########", " ======="],
  },
]
