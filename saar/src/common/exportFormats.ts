import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SAAR_ICON_SVG_MARKUP } from '../app/SaarLogoMark';

export type ExportFormat = 'txt' | 'docx' | 'pdf';

export interface ExportArtifactMeta {
  modelDisplayLabel?: string;
  stage?: string;
}

/**
 * Locked Saar 96x96 PNG mark (four-lobed S-Sutra thread #D8522B + Masi Black #1C1E21 droplet)
 * embedded natively into Word (.docx) OOXML headers.
 */
const SAAR_DOCX_LOGO_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAzRklEQVR42u19eYBcVZX+d869772q7k7SWQhr0p2kk5BeAtgRUNFKXIZVIQkVVHTcMzrqyDiLzqKVdhYddWZ0UEdQBvcfpLIgIIuK6XIb0TRLeklI0t1ZgECHbL1WvXfvOb8/qqttGJBNg+Nw/0r6Vb2673z3nvW75wEvjhfHi+PF8YIN+t8yUQUIOVB7e4aXz56taMzruvFr65BDe3s7A8Dy5QVBG5QAfRHe34LQNZs1mgM/2++uz8JoFub3fZHR76vg2zMZs6JQcJW/PXjZ6TMRBmeNOmkCYUFkaBYrpQWAACOx14PEuivF3DWgI/cvy/cdm7hfNmsonxf8Hu6K3zsANAtDeXgAuO91S6tn1crFSrSq5GS5MXRixAQFwatCoSAABIIhAqAoelVRPBgytijTprs7/e1renriyq5YM37vFwF4CrWxJg+/JVOXWjB7yruJ6H1M1KhQjCQCJ+qJQIaYLQM8PntRwAngVAQKtYZMtWWoAlC9hwhf+Mr6rq+3ATK+G/yLADzRwJYnow+uaXmtAp+yTK2jTlByGhMjnBIwSAmj3pcAesQSBgxhWAESxdRE9GQmzKqyJvCqGE5EVNWnAw5ShpF4/W8F/XVdfttPNQf+fTHU9HsgfCZAAGB/duk/CvTvFIoRp6WAEE0JDEa9HGLSO1Tx/ZTBrwYOm307a7cVx9UJbcnApNMNVSdWVy3wJGcHTOc7r69LW1MzGDuIIq4OOFSoI1CuLt/5z1S2HfRCg0Av9MonQLdkG2sWsvmvkCl7qOi9QnVaaG0sckAF/xkIXT9nc+eDj/tuDoyebHn+6/NC9HhBPnjF0kXe+3d6YG1oePpg7BIQ25mhodjr9f8N/95sviep7Lz/cwBU1E53trG6GryxytIfHSpKbBhh2jBU9bo41raF3+3eDwCaydhd6YfMwjt2x08lMM2Bd93dECyccpar6Pndq5YsDAz/k2GTHU68iKqflbLBmNP8wenhla0nX+LR1vaCqSN6oYSfz2Y525jXPV2N66sCu/qxki9FBlFAPOyBD8zPd34dALaubQ2GHqjRiku6PgvTEi+ek7K2Hkq1bEgAOsxO98zZ3PkwxtWZ5jIW7QCNf29/tvnPvOpnY0XgROITUkE4mMhXFmzoWvtCGuYXBoDxB+5d3bRuSmhyj40lcWhNmGIcTpy5fN6m+7dsyWTscvxagA+taj49NvQmUr0wFmm0zNUBExSKxKt6xXDK0v2J6h1VMN85Ob+tvwJg65H5Qvm8372yeWVo8a2S15RT9dMjGxwryYcWb+76jxfKRT3uAFQedM+apleQUvuYVzBAkaE4Ef/6ho3b79ra2hq0zu8QysP3rDz95OrA/p2ovj1lTPWYE5RERUSVJkVWzMRpQxQZRsnJUQZdMzjoP938/Z7DmoXBQIaoUHC9q5auDozcMOYVBFBgUDLgc+fmOzs1B6a28g46XoOPNwDZRuhtFzREidd/JyIrqlpl2cQiH2rYuP0uzWVs6/z5Qnn43jUtr50S2p9FzO8velQfKfpYAEwLDddG1lSHbKaEbKZH1kwNmGJRHC75UlG0NrT0kam15ie9K5teSnl4zJ6t16xtDRZs2rYxFvn7KYGxiagExFUlkX/TF0gb0PFVPeUot+/ypj9OGfP1oyUfT4tMOJZovmFT55otmYxdPruglIffmW18c4r4a14QjHoppQxHkWEkoj0i/gcevM0oH2SI8eRPYphlCj0/bfm0YSdIREs11kSG9VjR0eqGjZ13Ve6P9ZC+bPMPQqbXDMU+mRKaIFa9ZEG+63vH2x7Y4wp3HtKVbQxF6M9LomoJpuTlqDP8EQC0HADl4XdnG18dgr9W9Bo4QTwtMJFT7HYibRgY2rCgsLf4ZLffl22ckYi8NWL6aMrwSUOxT1KWp0WM/AMrm1Ys3ly4XzMZS1TQB7Pyl075v4koUAAQfFiB29Y1Nuof5A6orKxdKxsvCAO+fSTxyfQwCEadfH7Bxq6rtq5tDVqv7XC9K5eeYK38UhV1Ra/x1JDDRPRmX8TaBbd0PQoAWzIZCwAHZxcUAE4YyNDy2bO1snL3XtG0IPH07RTzOYNxEteENkxE7x8jOa+psWe0vT3DKwoF15tt/EbKmLceK3mfsoTY4WWnb+7+1fG0Bfb4Lf6KsTSXBeXEA486n4DddQoQTq5RArSPJZcyXHeo6ONpIYeJx039B2dmVxQKTjMZi0LB06QsaXkUfh1bZDKGbiz09l96xgVJ4O+oDuw5Q4nEsyJ7Brx+iNrwT13Zg1YB6vV0TUn1SgCaZmPV+lUAftXeDq64s38oO4CAsvFdXBPdp0qnWyZ41fYFG7perTkQtUF6L1u6CFbudaKRZWIm9A4FdPbS73QeeTZuYsXWPLCqZX7EeneiOmP80kHlUsui/O6DCqV8dg23as8vieglAECKX9U3dZ17PPNEx8ULqngYzVPSi0TREHuVyBC8yJ0AdM+euhAAyMqbqixXOVGJDJEX+fjS73Qe2ZLJ2Gfjo1MeXjMZu3hTZ58HPlVjDScCV23NiYz0SgDY9cGF4ZqyyvpBihklp5KINu3tWVpHgB4vr+j4uKHZ8sN4laa0YatQLXlRY7gDAH719b1JLgeG0vlFL0gZDopOt8tIvEkBWvE/VM4zGIWCVwWNDcr1I94fMITAq6oFLgSAhaVp5YhZ8UunoqrqI0uRF98EAPns8ZHNcfmR9oEMAUAiWm+IQExcdFJMirwbANYA/s09C09OVJqKXrXKMhh0+6I7dpeQzfJz1HmKNVlu/n7PYSbcWRMYGnNCzmtrV7axhq7tSADAsu4oOpXQcDAjtEYZSwAgOz7nPwgAls+eXdanRKcoAEMgw3ToQModrHymxof1lmmKSrmq4knuL4M38NwFMTBACpDz8ksC4FW9h860nk+rfKQ45gYI2M+E7qLTO1V1T3nSBfnfCgApQJoDb8lk7GRdykxVouUfJWBkbChOKteLZKaP11woEYUlHZjsaj4nz2t2QQnQCMGDsYhXwNRGtipl+JRK9nRx+owjifqX7z04tOyEG+6/cOGGnrxmMra9PVOe/zgp4HdlE35rbqjmwBX/mgCgDQqUV9FEvmbSMxAIc6eETylc5kAqqYvnOzdvfVxrrXGio0Xnb4od7czlwECG0ZiXxjYceNwK+g02Z0smY5cvL8hvK0543gBUAqzyhAqyPguzzC85TdUsiizmjEF+jHy+FwBikbGUNRAFFDo1HIpTBMQAkDL+yJiQlvUyYdQnJwBAe3uGK0A+l7xTGQHoGPuvKeSzdfnt3QCAzUDb+H1/cUHD1BNrgwUUB/MdyQkCmaZChggjlnEkMNg3FPsHGjfvOLCiUHAoAKqg/Brw882g2uez4tGGSdFnyytF9PUEZGKg0bBW1aYCHh6OP0zAvwOAUX14XBeLYZoRTEmfDGAQAAY03pOWcIhBU5gIJNTyvHXh+Cqdx4130Q3570++1pVtnFENc4Elvbgk+gqX4NTIqq0iLmvm8ZqlkqLkFYb42N5sy72J0x9Fgd5M1H1/+VFA69aB2p7jjnhOAKzPwlBbGfmH1yxdLdAPJF5flbLMY07gVSVRTY6WfGiYF1a+Z0B9XsuZl7ThKPGyEMADmoVZ17jrwNt7mncAOLvoBUR0/pZM5u+XFwrPPzGWz8tEcJY949QU/HtF8MehpbkKQFSRiErsvRARMYFQDgZUtLxdmWiqQJdXR7x8xPmP7c+23KEkXyTqvhOATqbT/M6McMW4rsnD969sOXdvtuVHQrrBA8vHvMjRknNEQG1ouNpyRFAXEE6rGDBDtmvM+QQgDogAYBkA7BpqsG1tEBX8IGUYReeTgOnMOTMP/RGNP9zzysACSnn4fZc3fzAN+WVk+O8T6NyjJZcMJ4K0YUwPLactwzDGGDhEioMEDEVMbmpoeFpoSBU4UnIu9soger0q37En23RT/6rm0ykPr9ms+Z0BUCmgUxtk75rmvyGLAhNWDJYkHklEa0NrQyaQ4icjiVsnQpd5pdaY7LsqYf0QJ7uIeFfExCURADhfFbTwnN3l4rjVb486KRli0rLX1NaVbQzzk6Lp55L+3vX6xoa9l7f8ILT8H0XRUw4Vk9gSYXpkA0t4zKveOJz4PzWGlkecNA+bYEli9PQR55ZEoGWxIjvi5NME3BMZttNCa4Zj50ecdwHzpdbiJ/2rm99J+bx/th4TPRvh/zx7Wvo0qr0mYn7r4dgrFMnU0IQlJ8MAvmmNXn/d+u6OtickshQgZLNM+bzvyzZdnWb+wJHY+5QhFfLnLsjvuKdjbatddm1H0pttur7KmLcfKrpkRmSDWORz9fmuP9+SydhnExFXnIO+VUvPjwK5TsGnDpZ8zIxwamAQi25TlWtAumlevueRZ3LPa1pbg4vqi69ImN4jXq8IrTHDsY+tQVhjDbzKZ+as7/rryTyn570DKjfbesnJVadq7fqU4bceLvqYAJoSmtB52SSGXzZ/Y9efzl3f/at1OaD/bXWprWtbg8dFpRWXULCxKGXOWsoYS2reXbmuAJGXdUXnH0tZtoOxSwKmq3pXN/3tikLBPVNVtCUDS/m8f2B143uskVuLHqcei32pJuQwZehwAvmLh/dXnztvQ/eX5uV7Htm6tjXYeUFD9FQk4K5sY7jzgoZobUeHm7Oxu31+vutKo3yeV7mrNuLQC/xg4pLI8F/tzy79CgGaz2af0U6gpxN+PpvlNfm89Geb/1+V5SseK46zF5hGofiLunzXl4EybQSLh6kS4gPAzgsaIl9rZpKPosX5bXsqOZaXaNPPLPHZJScSMI2Bk2Xz8w88oLmMpbaC61vVdEVo+YZh5x0ATAmMLXn5yPwN3Z9+OmM3oXayzR9IEV094kRVkUwLTRiL/DIR/86FG8uu6M4LGqLJNJdcJmPfNOVArQ3NdDaWTSkeKsX+0KI7dpcmg9GEJl/x/vZlmz+moE+M+fLvzErZcMT5z9Xnu/78mVTX6Jls4/5sS1u1pY9X2AsR06FS4tc0bO75kWazpmN6Hy8bF3x/tvEkFr6MDF6TeG1JRE9KWw5E9OL6jd0FArQ/2/jmkM23j5Z8UhvZYNT5zQs3dq+aXJLsXd30t9WB+acjsXOkoJrAmDEvf7VwY/dnnwqELRnYFQW43tWN7w+M+cJYIt5DZUZkg5LX/GgpfteSmx8Y2traGrRe0uGpDZID+J1XNL1WPN5AwDkl0XkKqiEiqEgpNPxQwLjXK27XeOjWed/dexQYZ1tc2+EJkN2rG99mib8Sixqv6msjG4w4eW/Dhq5rni6NTr/J1VyTh+9f3bScme4qevEM4sjymHO4eP6mzh9rJmMxLrB7Lz2jdlYkfy6qawPmk7wqil6RqLgp1tiic99euGn7WzQH7u5ptJGnn4WWl40kPpkamGBM5G0LN3R/Y+va1qDvSIesycP3X970ibQ1HyuDQFQTGFNy7i8WbOr5tyeCUKli9V7e9KcB8xfHnHhRlemRDWLBV65bv+29bYBsbW0NlnWUF8u+Nc2XEeivvOrLQ2YUvSAWVdFxlUmggIjStuyXetE+Ff+FvsdOuLqiEtsbM7SireB2Xt58ZQR8oygiDKLQ0BjEnFu38f7u31Rho6fM5+RA+3vOjRIZ+rlhPnPM+aTamqAo+tZFG7u+NZlv07+m5VwL/WrA3HQs8fBeYsMcVlmG4bJDbZkwEvsV8zZ2twPA44AlMqGhwTGPzOkbu7ZNBnbf5c3/FFn62yOxT6DENQGbUeeuWrRp++crKz6XA7e1QXavalwbWnPNqCsTc2dENhgT/+X69d3vU4A6Wlvtso6OpOey02dWh8HnLNFbElGMOO8IoLRlEzH/WjAEJF5RUWOhpbDGMmKvPx/1+q7TN3Xt0GzWdPTleVkHkt3Zxo9Usf3U0djHUwMOx7z84FvN3ResmxQUPiMAKqurP9v0vrQxXzpU9PH0yISjTq5r2Nj17rKqKNdgd61qviwd0DedaM2I01LIFFVbxojzAwHzz4reb4fi4dBS1UiC+1tu6v6+ZjKWCgXXu7r5X2pC/uvHxpK4KrAhqfaqSV4778YH9mzJwC6fnVXK5/2ebMsnU4Y+ejR2CZS4KmBTFHn/og3dX+rKNobN+Z64f03Tiipjf3SklDhR6MzIBkXFl+pu3PZ+zYE7bm01yzo6kgdWtcwPjW5KGz7jcMk5KNG0iM2Yk8Qw3e1EOrxiH4O8B05OM7c41ZdXW649lniIIJ4acgjVh0tOL1uwuftXFf+f8nnfe3nTbSHzhWW2hQ2KkJUL13fd9FRqk54Klb3Zc9OxDN1LRItEoIYwoDHOnH9L1wAyGVMW4JJXRsbcWRRNxw7xlJBDEexX1s+4hG9s2Lxt4DcZ90Z0myrlOyLDK46WysVzVewQ7y6Yv2n73skg7Mu2fDI09NGjJZcQiNMBm6KTP120qfs/NZOxu057qCoVpz5vmd9OpIhFv1i3vusDmgPj1lZDHR1J/6rm062lWwEsGEykFBmKGACTXu/AX/xmY+e9T5ZS6L9icT1c8C4QPsREU4adlKotRUx4JHb2VQ2b7ttVWVT9VzQtgadflbym0paNg/x0fmN3BuugTyQQPykAFcO7M9t4eRWZ/LHYJzMiG4x4/7GGDd3/+Dj2gpG7lVA/lvh4WhSEsZc7pShrF9zas29yhhQAlo/n2CtbURVEBN37xrNOgY+3EPGiodjFUyMbJl63+0TPX/jd7v1lEMqR7N7LWz4VWXzkSMknPA5C7PV9DRu7vlxx+fZlW25UldH6Dd1vn7zye7MtLRHhVoHOHYo1rg44ZNIHPdHaeTd23j452/m4WkZ7wVcEt39N0xlO+RuGsHQ4dvHU0IYlkV9w9fCK+vq3x+1o5xVtBde7uumadGDWHi05lzbMXvRVDZu6f/ZkBvl/+r3jvJhA+HIQ1DKZEeePTPWp6xSg1nH2Aln9h5Tl+tFE46mhDWORW5Ph4qULbu3Zp+N1AGqDrCgU3IpCwVGh4CbrQSKo5sB1N9z7cOLlEkD7awIbDsZSCpiW2IBu25c949QVBbj2AZDmcly3ofOjJdHPzohsIFAZc+JDQ/+5c3XzewnQ9kzG1OU7r6jf0P32SiZ1WUdH0r96yVkR6R1Oy8KfEnJIwC6n9Np5N3bePvkgYGW+E/Omcn1Ycxk7Z333/d7R65zIPdWBDY8lEldbc66MTHk/tbXJwZ6DrACR4EtFLzEAShlmYqwpV2afxgZUIt57L62rrbY121VxYk3ANObk2w0bu99S8dN3Zs9sNOruSURtyMRE6B2BnNOc7zn8bEmuE2y5bMtiS3qnKuqGnZamBSZKvHTGbC5cnL//oS0Z2OXLc0JtbbIn2/y5tOUPHS4miQFzyrIpenn3ok3d11WoK8jliNrapD/beKZlc7sXPWkkKQtfRXcq8QX1+W39moGlAtwzDfBWFOC6Vy1ZWGXML5zoNCqL7JEia0tzvuewIseENuld3XSXYX61EwUBPR0sZ63Jl8+qPfUOyJUBqbU1Z1qiE72oAAQiul0B2nX4IQMALMlbqgxHIioBEynT3zbnew4/W/bCBIMhCzM/3/mAd7iACHtrLEXHEl+yhlsCdbdtf8PiU1YU4Nrb23h9Nmvq811XFZ2/ekYUBB4iY04kNPyV3asb30aFgsPaVkttbdK9akkdg3/ovJ40kvh46rjwIXRhfX5bv2Zhnqnwy7sDTjMZ27Rp+65E5NM11piSF19l+ZTQ00oA2PO2r4UA4Al3RoYQexWvuqgVZvH4IuenBKCirxNCY2SIQKDRxMeG5F4CdOHVu+P1WRgmnD/mBamAg6KXrsO7w5sU4OfEXpgAIWvmberaMRbrhUS0r8ZSNJi4UmDM0ii0tz8wro5OGMiX1VG++89KIp+fEQWBQH3Ji1o21+9c3fxOurYj0dbWYIoZGlDgW4EhTAlt6EW3K/EFdZs6+55r+rjCtnBevjrs5BHLZL1CA0MXAsChaJYHgEDxyzEnCqhWWbas0jSZIfIbc0EqaCgf/WQG6cDRo4f2VnI6LfHiOYng9KJXTTED0NuWdXQk7ZnM86ovUz7vNQuz+Kbu7SXPFxHhwWrL0WDsSyGbpYG62zrGdwLa21hzOZ67vuuq2OsXZkQ28FoGIWK6bveqlrdTR0cyBw/G9fmuqxIn1xpCd5Lo+RMr/zlWsghQrMtR4007DhnSH1YHTGNeyIuetS97WrqSESgmbmfsdYiImImQiNZPZog8KQDLx5kA1tAsrwpLgCU+sPkHj5YqXkZ1FM61TGmoiqiCYO77rVXzx3fCwo33dyPhCwPCg9Xj6ihks3R6GNzalW08iSaBMCff+cFY9MszIxuIiit6kYD1ul2rmt5aIWjteaz7/UfEv2rhd7v3aw5Mz/cgRns7l9kW6BgXrnrFyeqnn1z5yCPHiocDxoBhIgUgoFMexxD5TTvAglLlfDxgGENtgK/wc5yidoK9oIrA4OBk8J4/CHmva1uDuZu3dY0l7kI7AYIrhcxnpZVvexwIyPGc9Z3vK4n/yowoCEXhSqIILV2/e2XTG6lQcMuRQXO+53Dut0W6nT1bCVBjdUDKRlYNIYDB9Iozs3N4rzdMw1x2uRExpcbLc0+fjtZJAYPqE40Ge53sQnn5rVJbNAemazsSzWZNw+YdXZLwOAgcHUtcKcV8VmoyCJkyCHPXd6+NvXx1RsqEXuFKTimw9I0dl7dkqVBwW1tbg7bjfPpF9df6Xp5JPSDfM0EhHGUQRABRnbo+m2WUey3AODnkfPl+ARNixYlAuYvJ82dYwFAbZE+2sXHXSfdazWbN3M3bukolusgSHqq2HB1N/JOCkAN4Tr7rPbGTr86IyiAUvdoqwrd2rG5es6yjI3likPV8CV/e0WzDBAXIKxJ4HJmwlfNPs15RI+WYB87LaIWn+ZQAnDBuIETwCBOQKJAoTj4zvLe6kjOPnfY7lUEmKrtJjLMA6MEn6LZnLfxMxlIefveaplekjf1Z9Ej6Pymf95rJ2AXf7ewcKcklhuiRKkvRsdjHKcNnpYVuvW/l0tlUgFueyUyAUPR6/YzIhKJIil6CNOFb2y9tWr2iUHC/FRCWLxcC1DKWeVUETGQIB8gcmeAXzUR6hledPR4HgIgefjKmHz8phVDQq1B4FSFgdpikGyordP4tXQOhofvThjDqBKS45OfZc9PZ9Xl5ruyxSh5l52XNmZTyLYOJ1FrGO/pXN3+9e/ZB3traGiz+bs99xQQXW6ZHqgIKj8W+lLKmdYqRm3dmzzxhRaEwAcJ/5TvfXXT+WzMiEzpFUlLY6pC/tXNV0+snzhk814UCENa16b5s4wwBvWYkEa0yrEzomJt/cKxSCQypalFgqAaqXlRhDe0py7jwG4xwY75MjAp8V9GpkEKrrTHeyTkKUPtAXUCAOqVbIsNUEklSlheeIINvISqnAp6r8Hdd2rS8KsBNJdXpsdeYCSBGTTgUU2tHh9va2hos3Nx5z5hzFwVED1dZio7GvpQyfI6Fu/W+lUtnrygU3LoMeB2gfQe73zHm5P/NiEzoRJOiaJSydMOO1S0X0vPZCZmMIYLGnt5dbfkkJ+qYQE7pZgCYGh1jABCXnJM2TCCiMScxQ7oAYF0eTw0AtZUvHjsSdip0rzVsvCqY6SICdPnsvQkADI+VbhhN5HBAZMacigF/ojfbOLe8xZ8512hra2tAhYLrX9W0Ih3S5pKitihampkyYex1Q/9A1xWL7tgdIwda1lE2zIs2br93pOQvDogOVECImM+exnJLRR0hkzHLC/D9B2f+cdHLDRUQSqJV1UZv3LF6yWueizrakkE5jX7Z0kXG0EeGEu9Tluyo8/2HR4o3K0DfvvrKpFzKoQtKXhEZYgPecWdfeleZsfl4e/xEw6nrs1lz5g+2jTBhS7VlDCVeBPrq/auWLEQesnVta3DW93Y9RMDnpoWGS947a+gkgNb3XHb6zBUFuC25x5Nyn7iFt2QyNgfwso6OpHdV0+utoZuKitqi03hmaKKSk43dQ8W3rCjAa7bsOnZlGmvaB/K0JZOxi7/bc9+odxdbxiMVEELLZ08bV0dUKLj2TMYsLxT8nX3RHxe93jgjMmHiEZcEU2qM2bBnVdMrylWtp+fy5HJgzWXsigLcA9mFp5L1Gwk0wyl8tTVk2Xzy3Dt2D2Jtq12HNt25esmZzPSyEed9lWWA9a4/GV9AT8uKqNhop7jRlWtzUmVMVUzm/QRo68k1qrkcHy5F/zqayC+nhTYcil0ckjknbe3392VbWla0FVzllIlms2ZLJmO3ZDJWc2ACJtoO7M82f9QY2lQUnRo7jWemOCw62TRE8uaL7thd2pLJmEq5s3o2/bB+VsvXVhQKTnPgRRu331sq0SWW6NEqQ9HRko8jw+dYdTeXF0IZhLUdHe6xvvCtsdf8jMiEsfdxLKg1hjbtWr2kqcLlmewGa2W+4wJra4NQW8HtWdPykhDR9y1z87DzpdqQw5HY39U/MON6zeW4/YFyptjC/GlkOGSCjjkRT2XnP/+EGOCpK2IKal+eMXNmHfqZZby06FQiS2MEOac+39NT0du7Vy1ZGFmzRRSnDjst1ViORDGo0C+I+K81bNq+63+onez8aSei+nUK/ZBhPm8w9qJQPyuywZiTjd3DxSsvumN3vGW8Zdm2i1umT03rJsu0HAQkol8tlpIPj5xUU1x2bUeye3XzspShWxPVE0edlmpDE8UiPx0K6A2V403LCwV/+wUNYWNNOh8aev2RUhKP54a6UW3Oq6+/f/CpCia5HPjNO5oWh57fpiofYObqYSelaQFHquglh+VzNnc+OGHL1rS8JBT92ZiIrbLGJqJb5m/oes26XI7a2trkWZUke1c2Xp4KbP5Y7JIpoQkS8T+ct6HnjypRMeXz/oGVTWdUB3QTEdcfKyUxE4fTQoORxA8HTHcnqtud0DGCptOW5saCcyJDc0SBkcTFhjmcGhp40Wt/rv6Da/I9caVw3pVtnFGtfFNk+JVHYl9KG4os0yF1OLtuU2ff1rWtwbJrO5Ldl7W0piLcmng9adRraXpoopKXn4yQXFbJ0q4oFNxP37B4yilBcFtg+LxjiS/NCk004vz1CzZ2v7Pyme7LllyaMvTyWEgiS7NIscSJvqQmMOmjsVeFuOlhEMSi2z2wcn6+84HKTulGt0kr/yggesWw80lNYILYu4saNm6//akoKvQb2c8Adnc2/SBt+dWDscS1KROWEt82b2P3usmVqgdWtcxPMa4JLV475hVFJwmBTNoyB1zOmEPLVOIxL3BeEyIKpoUGTuSQV/34vA3dXwJA16xttX9ybUey45JFs8JU+N2U4ZcfiX2pylIUEA6MJHrh4s3d9+cAbgNkYjdmW1oj0tucYvaomwDhx0Kjb1iQ7zumOVhqg9uz8vSTydqfe0V9yUsyJTCB8/L6+o3dtwJAb/b0i6cH0a2jXkFQxF4x5lUUKlXW2JAJXmTDIOSDzfmeRzQL0z6QoRWFguu9vPkzVZb/8kjRx9MiDovOf2/Bxp5LfhMrgp+O3s2Gr/IqI5ZhBmPnmDm3a3Xje1YU4DCQIc1mzeJNnX11Gzpf50XfGRDdW21NMC00XO715jEUewwlglgUVZZRG9kgNDiaiF4be/+yeRu6v7Q+mzVbx4V/b3bhqWEquD1ifvmRUhJXWYpCpgOJ9xcv3tx9v+ZyXPEmKi5lQ76zI070Eks4mLYUHSm7qK9irVq/L3taGm3wW1tbg/rNOw6MiX+3ITgiUKKABz659ZLWKgBYkN/xvcNFdwdBMZQIiIDayHC1ZRsQ7naCN87Nd2XLws8aVIS/uvH9IdNfHo2dCw1M4nWQlf/y6bhX9EyqVbtXNv9JdcRfPlrm53BkmUjwwfqNnV+cRFJyBGhXtjGcRvza2OOPLNMZifg5qpQGIbGMxwzx9sTJz9Mpue2U72zfO/H9CsXliqYl5GmjZV5yLHGlasuRJTowov6ixfme+57AEa0soImd0HtZ49lRxLfEgtljiY9npYJwJHE3zN/Y82bNZrmjr4+XdXQku1Y1/Wd1YN57pOSS6SkbjHn/7gX57uvKu6D54hTzl8ecHw6ZHopF709b3Pkz6b5rTR5+MsUFAHavavqQNfy5khcvUK0NrB118q4FG7v+6+lO3T9t5DpBcs02/WuNNR9+rOgSBpma0LCqfHb3o0MfW1HYW6wQrpofX3ajn2fPTc0aeiwYtNPc0FBNPLlos3Vta9D6QI1WjgTtzTZdwcSfF8WJw05KNQFFBngoTvTi+Zu77386gu4EM2FNy7kB9HtFwYzY+XhWOgiHEvnbBRu6Pqm5jEVbwe9a2XKqZb3PqU4PDJMXuefontTLWjvKC2lLprHm1HScTKYlEoDObGPYgx6/Jg+/9ZLWqhOr4n8A4cMjsZSdiZQNhhP9l3kbOj/6vKmJT+CH+n3Zli+nLP3JoaJzKJ8DsLHH3Ubwd6dt7LxrMn8yHIppcuuwil3p7mm04VBMkzmZu9csbTZe/94wriiJIPYST4tsqIrdXv2l9fmenmtaW4M/6ZjgnTIAPfXU+qVqLT+8d/d9488ysRO2vWHJa2sjc1PRawoEjZicQF42L99zn65tDejajmTX6sZ/r7H2qiOxcynDJmFavnh9548nF2w0mzW7hu618ZRQJy+uh97Y/Drv6Z8DQ8uOxs4BwIzI2lLi/2Puhu4PaS7H1NameBqG9DOmp4/zSHTfmpZPWaKPDDuPxCOuCTgUVRDjZlG5bjCyd535rW0jTx9VZuy8k46dLc69A9A3RdZUH4udI4BmRNaMOvnJCMlbmvM9+yY1bqj0aDIA/Glz6m9RouChff0XVP5WPggCeAV2rmp6V5Xlrw4mPpkWmmDM6c0NG7sureykvjVNZ8DjV0VRnh5aM+Llsw0buv5KMxnLhYJ7ouR2XtAQBdXpV4P1vQR6AwCMJBKHhsJqy/CQf5xzY9fHnk1bTHpWSajxng79q1reHlh8igknHi15D4JOCawVFXjFLqj+1EM7CKbPCh6NrS+mDVvvZZZzqCPGUmbzSlE9K22Yj8YeUE1qAhN4qFriz+5+9NjHVxT2FlVBJ9fNXRIiSO/b19uRyWRsoVBwp9QteBlDf0wAeXWvenjfvp9Xrp06b97SWqvUvWvP/TtWN32vxvBFQ867FDOY6Ny6fGeH5sBYB+2/vPnHzDhPyqK6Zyt1nZ3NQ9blQG/rWbwwYHvyWIIFhrSVwBlmajQEDCXeQUG1kTVe9ZFE5a/n57u/+Wx7kj7jHH7ldEy5eN75NVF7XuxlfdqymRpYO5R4GXGSeMXCyPI7qq39QsB6m2O5mzzfW4x1q4LvSof2v9LWXqWqrbEXORo7Xx0wpoYmYNIfGWDFnPXb/np5YW9pfRZm1qyZNZaCbwjhhMnzNiqfJCILIsOw/zLpvBuxw7QRZ76GmTOnzDD8sUTUKYCUZRuLXwMAe9rrQiKoh94VMaPoVZzokrPQOI8ARTs4QPAVQ7wlbfmrKWveJ0DjqPPJUCIyNbQ2Ve709Z2xWM6bn+/+pmazhtogz6bRx7MuolSK53Pz9+6u39B9BZG8RlQ3RUyl6ZENQgaGE8HRkvMjifjYKyeqNlE1o07kaMnJscSPu3fWpiyDoXeJ8qrT1ne9Zm6+qzCesqA1efiqmmnvh8rWxOg9c+Y1fKNQKLhT5857M7HJqPeiIp6Zzjtt7ry3FQoFN6duwTeBsNd5/dFp1dOumr2+855Y8MsqY+yYEximV+Zy4F+NJxaN8D2JKlRVU5bTBqYRANoKcEXxPU6gQ7GLhxJBwMD00AYhU+xFNkAoU5/vunLRTd29Zbvx7DttPaeULOXhc+OBWn1bz48A/Kj/iqYlI7G/JDS0gqAviSzPDJksU/lQNqDwCsRevVc9zKBtw87/JGXle3Nu2H73ZGLYunyjvekNPrrs5geGFbhIWN8Tef6EAj1AQwTybaqi5QgPpKoK4BMnnrj0BtWh/2YT/6OBtpHyjQD+gUl/GDG//GgsagiL37pt/qyGzX0D5S/LrqJDTEQ2IEIpcXW/Tsnw9trQUOwUHnoQwD0jzm2xjFvq8j09EwFrWzkgPW7HVCsJqskRM7V1bwewHcBn+i+tq+VwRoNL4rkCqlXyAQk5Y81RNnhohNH/7Rs6D04EU+OWlcoJuouJ6W+mc/BhVJ+4xyhQGtVjlJKXPrS//wNz6urewhzO9y4REHFZUOqZ+ZQwPPbH+/ft/eJpc+u3igTOsh9DVd1JMyO+Z9QrBApLNNXa8DQAAwAwAD9QCzPIhFlKgAedXOaogS3kprFYHiTVfV59X92mHYeemCl4vkX+512eq0wglwMvb8/w8kLB03f3HgX2bgWw9elijPaBPK0owD14xdJFqnKdVzrPKlBVxUNI15xGBg+FNTyblR8B4AjmIlH5kRKdScD0XzsSqsrmAgBfNmQOaCQnkVA/qu386RE9MjhclpMhYvJBdWUOj+4/NjajbsawgmapAsyoAYDlmQzP31TYC2DvZEekPZMx7b9PrQom74i2X/eGIORA6AFNJiKNB1G8/Q2LqwObPimPfF92OQQFwIksrLJ83sCYk7QhIE6q4bUEQsAJe2UNyqReninOf4cY05l5hojIr+WDVJlXBrBjD1YL7x28prisrsqHr1kngrlZgdHx1HmFvkBPPN2JxrxOeDbjrQp+W+N30jOOAEVbxRMoTHRI37em6d0pNm8eiv0CReIXHV3aQm3lmMGQPnisJDERgpRlGij6+hOPjNyuU6vq4hgHwwi1J5zQWOOl+AsYvJMVHwf0cwDmqEKIOAVxPwHAov7EkpEDVYr50w/TAwNFudRQ+W0miaoLEj+hSqZOnZp2QA3GXwahipHHPcfvuIXl8emYNU5bLHpdlDK8QonmetITp05JZlU+8tijw3tBODROScWgp1c+ikdHmPlwkOYlIN0cVZeuTkoj/0ygOUr0Xk+6TgmPWWtS3vtdI5avnlM3/1+I+S7j/alK5I6g79iQ0HllGg3IEh4+4o5NdGIPp+EkBqaJQsaP8z88cZ7hOIzjA8AEE4C3DTrvYy9JSCatxiwaN2j2rMLeo5b1nirLGHYCAS7TDzZERYcvMWSdT0rXQvw9jz766AipzYCIWehTpBBRvYHhLzjS13dMVff4cOxfAw7+oeT1q/rBhkhELxp2XqsMqyFsXXbrgVEdZy8E4MVpy6GqaqKKFGgvUO419IcDwHjbGGbaXnQCAJyyRF7K3Qr37KmzAOA83REQUSKSTAl5bu/DqXcc2N/7XUN41Jj0xQ/u23M1kLH79u3s37+n96KRoaON4RA179/T+6Z9+/b1ATAP7uv/oo2jl1uoPLKv/1v9B1JrawJzaoW9oIRbAGDXOHvBi3+pJQIRUdHJWMy+GwCy+T+grokVtsUAqnsA6g8sm3ILGD0fANV/fW9cJgXLhlEnBwMiM5qoMOFjHW9cfEp/f9+Vi6rHvlfO95QNOQA+fPjwYN+RvmOV/4/ngsyiVPyzvj1zVnZlG+cC+vcjzkuK2Yx62atI3UwAFl69O96SyVgQnz8mgpQltszd96KnfzwekT+cHTDOtnh5/hdjTPrDasMYdd6T6it6Vy9qAaBb17YG8/I9j4D181NDwyWvLmA6ZYYLvqFvywR37Xj4kGYyhIlOPpDxf0/8XwHSTIbu2vHwIV07HFYrfTNgnp14uOqA2YA/vSDfcawz2xgCwNxZAy+zoDOLTlyaGQq5a00eHtnj19T8uP1QdoL4S5tiESigKWtCRfQeAnTo5BrVHLgqMp8bdXLP1JDDwdjFIdNr+kcO37JzZctp43UDndTLjTT3a+YFAUqFgutbtaSu71DxtoD5VYOJL02LOBxx/scj5L+qOfDBgRPG8zX83sAwA6Ax8R5ON/1P/vLvWDscV7YwQFjbansPF++2RGeWnEpgaVQTt2zBTTt2VtLEe1ef0URGCk50ZtH5eEpoQxHsYaace/TY+nlP0bx76yWtVbPTxTepco4ZcwaT8eOkwMPq6ZV1mzr7KgX/3pVNLzWWfzrqvKkJjHk69sLvahzf7unZMvW8L9v07wHzN0bV+xqmKcXAfgbApZMqcN07s82rq5k2m8BOH0x8KTJcnyb6us6e8pHe1c3fU8i9EegADCgWPYWUXkIoXcxsFo85QZxIaVpgIkAPONDr6zd19q3PZk0rIHpJB/d24bMMhFAkBBiI/jsBqj093PaHugPKLmeOceBW03u4+JOQ+Zzh8WLJcOz/bPHmnqs1l7HoKZ/C351taY2Ar4eGmo7EHiISh9aEVYYhqohVlRQIDBGjTBaOvcbGIJwWGCSiW736t9Xne3o0mzXtjXla0QbXt7r5Y6mAPnGkOF6oeQYtBf7X24DHoX5tR2KYr4JqbIloOBafCsxne1c2X0xtBYeBAdIsTEO+s2PPKF5Z8vrJyNDh6akgNAQcS7wei72MOcGoFxyLvQwmXi0TpqdMmGJ6xIl+rOfIwPKy8GHaGwdoRRtc7+XNVxqmtqHYu4CJncoIM//F8T688YLtgMcRvy5v/pspAf/zobEktsYEkcFwEXrlovXdt5QpHwNUKdg/vOqsujGKr7RM55e8nmEIUywTgwDn4b3qYNqYDhF3m4rcUL95x4FKoT4/e7auKRMLrrDgrxe9BG68mcdQLB9cuKnrC/9nXuIzOclF+bzvW9307ZrQvPlg0ZdCRhQyxSr04QrlRTMZi+UAtU2wIWj7GxefnFZbrwnVIiBVR4c1lj2VFzw8GeOif03zX6jgM4kqeUF8QmTCQee/smBD9/+911hNzpju7zktEp22IR2Yiw6P+ZgYQU1gyIncUPL0d4s3dfZVivinph8yC8/ZnTyVnn6yF7n1XrF0kfHyycDwqgkeasoGo96vf6y2+y2tJ+f+773IbTIIBOjWS1qrTkiXrksbfuNjsReo+mmBCRLVg6r0ZRZ8rW4ciMcVRNoz3I7yCc0ngrIv29ggoHeK8ntDg+mDsUuI2MwIDcei1z1aG77vpdd2JC/0+yR/H17mOSGA/dmWNg/9OACMOClZomhKYFB0coxIv5+Abg9J7n5sLL3nlls7ipWKWg7g11/SmpoWuXmW/NmG6EIncn7KmqlDiYcXxNUhh6rqCJqry3e/+DLPJ1NH1AbZv6ZpBYE/bZmWjVReZ0sIpoTlE8+jXkpQPByW08aD4zWUaU7kFCidUmUpVABDiaioupTloMoynOgvxeMv6zZ2/uTF19k+xah4IjsvaIiqa1JrHeH9lmmxKsopalUHgC0RB4YmfGgPwInCiQoAMUS2OuDygWeVLgG+eLAvuq58zOm5tyn4gwdgMggA8NM3LJ5yamQuMeDVJdFMyDQrZIaMC7zSW49BMFwGpCSCWHQgbXgLETY+MhJ+b9mtHaNPvPeLADxDN7Xyt53ZM09IQVpLkjQTeGFg+AQCakQFDB5KRB4TyK4QvM1433HaTb9mMIznmDx+D1TO/6pROWP2VB1tf3PKA6zZrNHf00X2vxKM9VmYcioaE68VqXR01/Fr67N4UegvjhfHi+PF8czG/weu130IFjcFSwAAAABJRU5ErkJggg==';

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatInlineMarkdownHtml(line: string): string {
  let out = escapeHtml(line);
  out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
  out = out.replace(
    /`([^`]+)`/g,
    '<code style="font-family:\'Space Mono\',ui-monospace,monospace;font-size:9.5pt;background:#EFECE4;color:#5C4033;padding:1px 5px;border-radius:3px;">$1</code>'
  );
  return out;
}

function markdownToFormattedHtml(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const htmlParts: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      htmlParts.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    const speakerMatch = trimmed.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (speakerMatch) {
      closeList();
      const speaker = escapeHtml(speakerMatch[1]);
      const spoken = formatInlineMarkdownHtml(speakerMatch[2]);
      htmlParts.push(
        `<p class="speaker-turn"><span class="speaker-badge">${speaker}</span> ${spoken}</p>`
      );
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      closeList();
      const level = Math.min(3, hMatch[1].length);
      const tag = level === 1 ? 'h2' : level === 2 ? 'h3' : 'h4';
      htmlParts.push(`<${tag}>${formatInlineMarkdownHtml(hMatch[2])}</${tag}>`);
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdownHtml(bulletMatch[1])}</li>`);
      continue;
    }

    const numMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (numMatch) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdownHtml(numMatch[1])}</li>`);
      continue;
    }

    closeList();
    htmlParts.push(`<p>${formatInlineMarkdownHtml(trimmed)}</p>`);
  }

  closeList();
  return htmlParts.join('\n');
}

function buildStyledDocumentHtml(title: string, text: string, meta?: ExportArtifactMeta, includeWebToolbar = false): string {
  const cleanTitle = title.replace(/_/g, ' ').trim();
  const dateStr = new Date().toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const bodyHtml = markdownToFormattedHtml(text);
  const modelPill = meta?.modelDisplayLabel
    ? `<span class="doc-model-pill">${escapeHtml(meta.modelDisplayLabel)}</span>`
    : '';
  const stageEyebrow = meta?.stage ? `SAAR · ${escapeHtml(meta.stage.toUpperCase())} · SUTRA LABS` : 'SAAR · SUTRA LABS';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(cleanTitle)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;0,500;0,600;0,700;1,400&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet" />
<style>
  @page { margin: 20mm 18mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "EB Garamond", Garamond, Georgia, serif;
    color: #1C1E21;
    background: #FAF8F3;
    line-height: 1.64;
    font-size: 12.5pt;
    max-width: 740px;
    margin: 0 auto;
    padding: 28px 24px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .doc-header {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    border-bottom: 2px solid #D8522B;
    padding-bottom: 14px;
    margin-bottom: 22px;
  }
  .doc-logo {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
  }
  .doc-brand {
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 8.5pt;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #D8522B;
    margin-bottom: 4px;
  }
  h1 {
    font-family: "EB Garamond", Garamond, Georgia, serif;
    font-size: 21pt;
    margin: 0 0 6px 0;
    color: #1C1E21;
    font-weight: 700;
    line-height: 1.15;
  }
  .doc-meta {
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 8.5pt;
    color: #5C4033;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .doc-model-pill {
    display: inline-block;
    padding: 1px 7px;
    border-radius: 4px;
    background: #EFECE4;
    border: 1px solid #C29B38;
    color: #5C4033;
    font-weight: 700;
  }
  h2 {
    font-family: "EB Garamond", Garamond, Georgia, serif;
    font-size: 15.5pt;
    color: #1C1E21;
    margin: 20px 0 7px;
    border-bottom: 1px solid rgba(92, 64, 51, 0.22);
    padding-bottom: 3px;
  }
  h3 {
    font-family: "EB Garamond", Garamond, Georgia, serif;
    font-size: 13.5pt;
    color: #5C4033;
    margin: 15px 0 5px;
  }
  h4 {
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 9.5pt;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #5C4033;
    margin: 12px 0 4px;
  }
  p { margin: 0 0 10px 0; }
  ul { margin: 4px 0 12px 20px; padding: 0; }
  li { margin-bottom: 5px; }
  li::marker { color: #D8522B; }
  .speaker-turn {
    margin: 10px 0;
    padding: 9px 13px;
    background: #EFECE4;
    border-left: 3px solid #D8522B;
    border-radius: 0 6px 6px 0;
  }
  .speaker-badge {
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 8.5pt;
    font-weight: 700;
    color: #D8522B;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-right: 7px;
  }
  .doc-footer {
    margin-top: 30px;
    padding-top: 10px;
    border-top: 1px solid rgba(92, 64, 51, 0.24);
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 8pt;
    letter-spacing: 0.06em;
    color: #5C4033;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .saar-print-toolbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    margin: -14px -10px 18px;
    background: #EFECE4;
    border: 1px solid rgba(92, 64, 51, 0.28);
    border-radius: 8px;
    font-family: "Space Mono", ui-monospace, monospace;
    font-size: 9pt;
    color: #5C4033;
  }
  .saar-print-toolbar button {
    font-family: "EB Garamond", Garamond, Georgia, serif;
    font-size: 11.5pt;
    font-weight: 600;
    padding: 5px 12px;
    border-radius: 6px;
    border: 1px solid rgba(92, 64, 51, 0.35);
    background: #FAF8F3;
    color: #1C1E21;
    cursor: pointer;
  }
  .saar-print-toolbar button.primary {
    background: #D8522B;
    border-color: #B5401E;
    color: #FAF8F3;
  }
  @media print {
    .saar-print-toolbar { display: none !important; }
    body { padding: 0; background: #FAF8F3; }
  }
</style>
</head>
<body>
  ${includeWebToolbar ? `<div class="saar-print-toolbar"><span>SAAR PDF EXPORT</span><div style="display:flex;gap:8px;"><button type="button" class="primary" onclick="window.print()">Print / Save PDF</button><button type="button" onclick="window.close()">Close</button></div></div>` : ''}
  <div class="doc-header">
    <div class="doc-logo">${SAAR_ICON_SVG_MARKUP}</div>
    <div style="flex:1; min-width:0;">
      <div class="doc-brand">${stageEyebrow}</div>
      <h1>${escapeHtml(cleanTitle)}</h1>
      <div class="doc-meta">
        <span>Exported ${escapeHtml(dateStr)}</span>
        ${modelPill}
      </div>
    </div>
  </div>
  <div class="doc-body">
    ${bodyHtml}
  </div>
  <div class="doc-footer">
    <span>SAAR · SHRUTI · SMARAN · MANNAN</span>
    <span>SUTRA LABS · ARCHITECTURE OF PRESENCE</span>
  </div>
</body>
</html>`;
}

// --- Zero-Dependency OpenXML (.docx) Builder with Embedded Locked Saar Mark ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBlob(files: Array<{ name: string; content: string | Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
    const crc = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // Store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const endRecord = new Uint8Array(22);
  const ev = new DataView(endRecord.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const zipParts: BlobPart[] = [
    ...localParts.map((p) => new Uint8Array(p)),
    ...centralParts.map((p) => new Uint8Array(p)),
    new Uint8Array(endRecord),
  ];
  return new Blob(zipParts, {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

function inlineMarkdownToWordRuns(
  line: string,
  baseOpts?: { color?: string; sz?: string; bold?: boolean; italic?: boolean }
): string {
  const baseColor = baseOpts?.color || '1C1E21';
  const baseSz = baseOpts?.sz || '24';
  const tokens: Array<{ text: string; bold?: boolean; italic?: boolean; code?: boolean }> = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push({ text: raw.slice(2, -2), bold: true });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push({ text: raw.slice(1, -1), italic: true });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ text: raw.slice(1, -1), code: true });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex) });
  }
  if (tokens.length === 0) tokens.push({ text: line });

  return tokens
    .map((t) => {
      if (t.code) {
        return `<w:r><w:rPr><w:rFonts w:ascii="Space Mono" w:hAnsi="Space Mono" w:cs="Space Mono"/><w:color w:val="5C4033"/><w:shd w:val="clear" w:color="auto" w:fill="EFECE4"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">${escapeXml(t.text)}</w:t></w:r>`;
      }
      const rPrParts: string[] = [
        '<w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond" w:cs="EB Garamond"/>',
        `<w:color w:val="${baseColor}"/>`,
        `<w:sz w:val="${baseSz}"/><w:szCs w:val="${baseSz}"/>`,
      ];
      if (t.bold || baseOpts?.bold) rPrParts.push('<w:b/>');
      if (t.italic || baseOpts?.italic) rPrParts.push('<w:i/>');
      return `<w:r><w:rPr>${rPrParts.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(t.text)}</w:t></w:r>`;
    })
    .join('');
}

function buildLogoDrawingRun(): string {
  // 34pt x 34pt = 431800 x 431800 EMUs
  const cx = 431800;
  const cy = 431800;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Saar Logo"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="2" name="saar-logo.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

function buildDocxBlob(title: string, text: string, meta?: ExportArtifactMeta): Blob {
  const cleanTitle = title.replace(/_/g, ' ').trim();
  const dateStr = new Date().toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const stageEyebrow = meta?.stage
    ? `SAAR · ${meta.stage.toUpperCase()} · SUTRA LABS`
    : 'SAAR · SUTRA LABS';
  const metaLine = meta?.modelDisplayLabel
    ? `Exported ${dateStr}   ·   ${meta.modelDisplayLabel}`
    : `Exported ${dateStr}`;

  const paragraphs: string[] = [];

  // Brand Header with Embedded Locked Saar Mark + Space Mono Eyebrow
  paragraphs.push(
    `<w:p><w:pPr><w:spacing w:after="60"/></w:pPr>${buildLogoDrawingRun()}<w:r><w:rPr><w:rFonts w:ascii="Space Mono" w:hAnsi="Space Mono"/><w:b/><w:color w:val="D8522B"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">   ${escapeXml(stageEyebrow)}</w:t></w:r></w:p>`
  );

  // Title (EB Garamond, Masi Black #1C1E21)
  paragraphs.push(
    `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond"/><w:b/><w:color w:val="1C1E21"/><w:sz w:val="42"/></w:rPr><w:t>${escapeXml(cleanTitle)}</w:t></w:r></w:p>`
  );

  // Exported Date & Model Pill + Agni Vermilion (#D8522B) Bottom Rule
  paragraphs.push(
    `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="D8522B"/></w:pBdr><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Space Mono" w:hAnsi="Space Mono"/><w:color w:val="5C4033"/><w:sz w:val="17"/></w:rPr><w:t>${escapeXml(metaLine)}</w:t></w:r></w:p>`
  );

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Speaker turn: [Speaker 1] ...
    const speakerMatch = trimmed.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (speakerMatch) {
      const speaker = escapeXml(speakerMatch[1].toUpperCase());
      const spokenRuns = inlineMarkdownToWordRuns(speakerMatch[2]);
      paragraphs.push(
        `<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="D8522B"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="EFECE4"/><w:ind w:left="160"/><w:spacing w:before="80" w:after="120" w:line="310" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Space Mono" w:hAnsi="Space Mono"/><w:b/><w:color w:val="D8522B"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${speaker}  </w:t></w:r>${spokenRuns}</w:p>`
      );
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      paragraphs.push(
        `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="C29B38"/></w:pBdr><w:spacing w:before="120" w:after="160"/></w:pPr></w:p>`
      );
      continue;
    }

    // Blockquote
    const bqMatch = trimmed.match(/^>\s+(.*)$/);
    if (bqMatch) {
      const bqRuns = inlineMarkdownToWordRuns(bqMatch[1], {
        color: '5C4033',
        sz: '23',
        italic: true,
      });
      paragraphs.push(
        `<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="16" w:space="8" w:color="C29B38"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="EFECE4"/><w:ind w:left="200"/><w:spacing w:before="80" w:after="120" w:line="300" w:lineRule="auto"/></w:pPr>${bqRuns}</w:p>`
      );
      continue;
    }

    // Markdown headings (mapped to Word Heading1/2/3 styles for Navigation Pane)
    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const styleId = level === 1 ? 'Heading1' : level === 2 ? 'Heading2' : 'Heading3';
      const sz = level === 1 ? '31' : level === 2 ? '27' : '24';
      const color = level === 1 ? '1C1E21' : '5C4033';
      const hRuns = inlineMarkdownToWordRuns(hMatch[2], { color, sz, bold: true });
      paragraphs.push(
        `<w:p><w:pPr><w:pStyle w:val="${styleId}"/><w:keepNext/><w:spacing w:before="220" w:after="80"/></w:pPr>${hRuns}</w:p>`
      );
      continue;
    }

    // Numbered list (preserves explicit numbering)
    const numMatch = trimmed.match(/^(\d+\.)\s+(.*)$/);
    if (numMatch) {
      const runs = inlineMarkdownToWordRuns(numMatch[2]);
      paragraphs.push(
        `<w:p><w:pPr><w:ind w:left="360" w:hanging="220"/><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond"/><w:b/><w:color w:val="D8522B"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${escapeXml(numMatch[1])} </w:t></w:r>${runs}</w:p>`
      );
      continue;
    }

    // Bullet list
    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      const runs = inlineMarkdownToWordRuns(bulletMatch[1]);
      paragraphs.push(
        `<w:p><w:pPr><w:ind w:left="360" w:hanging="180"/><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond"/><w:color w:val="D8522B"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">•  </w:t></w:r>${runs}</w:p>`
      );
      continue;
    }

    // Standard paragraph
    paragraphs.push(
      `<w:p><w:pPr><w:spacing w:after="140" w:line="320" w:lineRule="auto"/></w:pPr>${inlineMarkdownToWordRuns(trimmed)}</w:p>`
    );
  }

  // Footer (Space Mono, Rudraksha Brown #5C4033, Chandan Ochre border accent)
  paragraphs.push(
    `<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="6" w:space="6" w:color="C29B38"/></w:pBdr><w:spacing w:before="280"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Space Mono" w:hAnsi="Space Mono"/><w:color w:val="5C4033"/><w:sz w:val="16"/></w:rPr><w:t>SAAR · SHRUTI · SMARAN · MANNAN · SUTRA LABS</w:t></w:r></w:p>`
  );

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1260" w:right="1152" w:bottom="1260" w:left="1152"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const isoNow = new Date().toISOString();

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="EB Garamond" w:hAnsi="EB Garamond" w:cs="EB Garamond"/>
        <w:color w:val="1C1E21"/>
        <w:sz w:val="24"/>
        <w:szCs w:val="24"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="140" w:line="320" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1C1E21"/><w:sz w:val="31"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="5C4033"/><w:sz w:val="27"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="5C4033"/><w:sz w:val="24"/></w:rPr>
  </w:style>
</w:styles>`;

  const corePropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(cleanTitle)}</dc:title>
  <dc:creator>Saar · Sutra Labs</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:modified>
</cp:coreProperties>`;

  const appPropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Saar by Sutra Labs</Application>
</Properties>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/saar-logo.png"/>
</Relationships>`;

  return buildZipBlob([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'docProps/core.xml', content: corePropsXml },
    { name: 'docProps/app.xml', content: appPropsXml },
    { name: 'word/_rels/document.xml.rels', content: docRelsXml },
    { name: 'word/styles.xml', content: stylesXml },
    { name: 'word/media/saar-logo.png', content: base64ToUint8Array(SAAR_DOCX_LOGO_PNG_B64) },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

function sanitizeFileName(title: string): string {
  return (
    title
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'saar_export'
  );
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(new Error('Failed to encode export file.'));
    reader.readAsDataURL(blob);
  });
}

async function shareFileNatively(
  fileName: string,
  data: string,
  isBase64: boolean,
  dialogTitle: string
): Promise<string> {
  const path = `saar_exports/${fileName}`;
  await Filesystem.writeFile({
    path,
    data,
    directory: Directory.Cache,
    ...(isBase64 ? {} : { encoding: Encoding.UTF8 }),
    recursive: true,
  });
  const { uri } = await Filesystem.getUri({
    path,
    directory: Directory.Cache,
  });
  await Share.share({
    title: fileName,
    files: [uri],
    dialogTitle,
  });
  return `Shared ${fileName}`;
}

function getNativePrintBridge(): { printHtml?: (html: string, jobName: string) => void } | null {
  if (typeof window === 'undefined') return null;
  const bridge = (
    window as unknown as {
      SaarPrintBridge?: { printHtml?: (html: string, jobName: string) => void };
    }
  ).SaarPrintBridge;
  return bridge && typeof bridge.printHtml === 'function' ? bridge : null;
}

function printViaHiddenIframe(html: string): boolean {
  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      document.body.removeChild(iframe);
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 1500);
      }
    }, 300);
    return true;
  } catch {
    return false;
  }
}

export async function exportArtifactFormatted(
  title: string,
  text: string,
  format: ExportFormat,
  meta?: ExportArtifactMeta
): Promise<string> {
  const safeName = sanitizeFileName(title);
  const cleanTitle = title.replace(/_/g, ' ').trim();
  const isNative = Capacitor.isNativePlatform();

  if (format === 'txt') {
    const modelLine = meta?.modelDisplayLabel ? `Model: ${meta.modelDisplayLabel}\n` : '';
    const header = `${cleanTitle}\n${'='.repeat(Math.min(60, cleanTitle.length))}\nExported: ${new Date().toLocaleString()}\n${modelLine}\n`;
    const fullText = header + text;
    if (isNative) {
      return shareFileNatively(`${safeName}.txt`, fullText, false, 'Share Saar Text Export');
    }
    const blob = new Blob([fullText], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, `${safeName}.txt`);
    return `Exported ${safeName}.txt`;
  }

  if (format === 'docx') {
    const blob = buildDocxBlob(title, text, meta);
    if (isNative) {
      const b64 = await blobToBase64(blob);
      return shareFileNatively(`${safeName}.docx`, b64, true, 'Share Saar Word Document');
    }
    triggerBlobDownload(blob, `${safeName}.docx`);
    return `Exported formatted Word document (${safeName}.docx)`;
  }

  // PDF Export
  // 1. Native Android APK: invoke Android PrintManager via SaarPrintBridge (Option A)
  //    Never navigates the main WebView; provides native Save-as-PDF + Back/Cancel + vector Indic/CJK fonts.
  const nativePrint = getNativePrintBridge();
  if (isNative && nativePrint?.printHtml) {
    const cleanHtml = buildStyledDocumentHtml(title, text, meta, false);
    nativePrint.printHtml(cleanHtml, cleanTitle || safeName);
    return `Opened Android Print / Save as PDF dialog for ${safeName}`;
  }

  // 2. Native fallback (e.g. iOS Capacitor or APK without print bridge): NEVER call window.open inside WebView
  if (isNative) {
    const cleanHtml = buildStyledDocumentHtml(title, text, meta, false);
    return shareFileNatively(`${safeName}.html`, cleanHtml, false, 'Share Formatted Saar Document');
  }

  // 3. Web / PWA: open formatted print view with Close + Print toolbar, or fall back to hidden iframe print
  const webHtml = buildStyledDocumentHtml(title, text, meta, true);
  const printWin = window.open('', '_blank', 'width=840,height=960');
  if (printWin) {
    printWin.document.open();
    printWin.document.write(webHtml);
    printWin.document.close();
    printWin.focus();
    setTimeout(() => {
      printWin.print();
    }, 300);
    return `Opened formatted PDF print view for ${safeName}`;
  }

  if (printViaHiddenIframe(buildStyledDocumentHtml(title, text, meta, false))) {
    return `Opened PDF print dialog for ${safeName}`;
  }

  const blob = new Blob([webHtml], { type: 'text/html;charset=utf-8' });
  triggerBlobDownload(blob, `${safeName}.html`);
  return `Popup blocked — downloaded formatted ${safeName}.html (open & Print to PDF)`;
}
