"""Zoom a fixed celestial target along a bounded path in screen coordinates."""
import math

import cv2
import numpy as np


def ease(value):
    """Smooth start and finish with a constant-speed middle for long flights."""
    t = min(1., max(0., value))
    ramp = .25
    if t >= 1-ramp:
        return 1 - ease(1-t)
    if t >= ramp:
        return (t-ramp/2)/(1-ramp)
    u = t/ramp
    return ramp*u**3*(1-.5*u)/(1-ramp)


def level_blend(ratio, last):
    """Blend neighbouring sample levels only near their crossover."""
    lod = min(last, max(0., math.log2(max(1., ratio))))
    lower = int(lod)
    weight = min(1., max(0., (lod-lower-.38)/.62))
    return lower, weight*weight*(3-2*weight)


class FlightImage:
    """Filter dense star fields before perspective sampling, keeping the same pixel centres."""

    def __init__(self, image):
        self.levels = [image]
        self.last = max(0, int(math.log2(max(image.shape[:2])/600)))

    def project(self, matrix, size, border=(0,0,0)):
        # Linear scale at the viewport centre accounts for rotation and mirrored plates.
        inverse = np.linalg.inv(matrix)
        ray = inverse @ np.array([size[0]/2, size[1]/2, 1.])
        ratio = math.sqrt(abs(np.linalg.det(inverse)) / max(abs(ray[2])**3, 1e-12))
        level, weight = level_blend(ratio, self.last)
        while len(self.levels) <= level + int(weight > 0):
            previous = self.levels[-1]
            h, w = previous.shape[:2]
            self.levels.append(cv2.resize(previous, (max(1,w//2),max(1,h//2)), interpolation=cv2.INTER_AREA))

        def sample(index):
            image = self.levels[index]
            dy, dx = np.divide(self.levels[0].shape[:2], image.shape[:2])
            to_original = np.array([[dx,0,(dx-1)/2],[0,dy,(dy-1)/2],[0,0,1]])
            return cv2.warpPerspective(image, matrix @ to_original, size, borderValue=border)

        base = sample(level)
        if weight == 0:
            return base
        return cv2.addWeighted(base, 1-weight, sample(level+1), weight, 0)



class FocusZoom:
    def __init__(self, origin, target, start, end, width, height):
        self.target = np.asarray(target, dtype=float)
        self.center = (np.array([width, height], dtype=float) - 1) / 2
        delta = self.target - origin
        # Include even a target just beyond the initial raster, with a small margin.
        overflow = np.max(np.abs(delta) * start / (.96 * self.center))
        self.start = start / max(1., overflow)
        self.end = end
        self.initial_offset = delta * self.start

    def at(self, progress):
        scale = self.start * (self.end / self.start) ** progress
        # The target moves from its initial screen pixel straight to the centre.
        # Its remaining screen distance is independent of the growing zoom.
        offset = self.center + (1 - progress) * self.initial_offset - scale * self.target
        return scale, np.array([[scale, 0., offset[0]], [0., scale, offset[1]], [0., 0., 1.]])
