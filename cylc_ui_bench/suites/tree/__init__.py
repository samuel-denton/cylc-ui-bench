"""Tree view rendering in the ref's test DOM (happy-dom or jsdom)."""
from .. import Suite


class TreeSuite(Suite):
    name = 'tree'
    description = 'Tree view rendering (mount, expand jobs, update, filter) and memory'
    default_iterations = 5
    # rendering is slow and memory hungry, see the README
    default_scales = ('2x500x2',)
    vitest_args = ('--pool=forks',)
