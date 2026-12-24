"""The made-up world: three brands on Arbiter, their stores, partners, survey and tests.
Every name is invented. Replace this file (and synth.py) with a tenant's real exports to run
the same pipeline on real data."""

START = "2026-09-01"   # day 0 of the synthetic quarter
DAYS = 91

CHANNELS = ["meta", "google", "reddit", "affiliate", "creator", "email", "organic", "wom"]
CHANNEL_LABEL = {
    "meta": "Meta Ads", "google": "Google Ads", "reddit": "Reddit Ads", "affiliate": "Affiliates",
    "creator": "Creators & podcasts", "email": "Email (Klaviyo)", "organic": "Organic & direct", "wom": "Word of mouth",
}
PAID = ["meta", "google", "reddit"]

# Which platform claims conversions for a channel (the platform's own reporting).
# Reporting currency is USD. Fixed rates keep the synthetic quarter the same on every run.
USD = {"USD": 1.0, "GBP": 1.3, "EUR": 1.1, "CAD": 0.72, "AUD": 0.65}

PLATFORMS = {
    "meta": {"label": "Meta Ads Manager", "channel": "meta", "window": "7-day click, 1-day view"},
    "google": {"label": "Google Ads", "channel": "google", "window": "30-day click, data-driven"},
    "reddit": {"label": "Reddit Ads", "channel": "reddit", "window": "28-day click, 1-day view"},
    "klaviyo": {"label": "Klaviyo", "channel": "email", "window": "5-day click or open"},
    "impact": {"label": "Impact (affiliates)", "channel": "affiliate", "window": "30-day link click or code"},
    "creators": {"label": "Creator platform", "channel": "creator", "window": "code or link"},
}

SURVEY_OPTIONS = {
    "Instagram / Facebook": "meta",
    "Google search": "?google",          # ambiguous: paid or organic, decided by click evidence
    "Reddit": "reddit",
    "A blog or review site": "affiliate",
    "Creator, influencer or podcast": "creator",
    "Email from you": "email",
    "Friend or family": "wom",
    "Other": "?text",                    # free text, read through samples.json
}
ANSWER_FOR = {"meta": "Instagram / Facebook", "google": "Google search", "reddit": "Reddit", "affiliate": "A blog or review site",
              "creator": "Creator, influencer or podcast", "email": "Email from you", "organic": "Google search", "wom": "Friend or family"}

# Free-text "Other" answers. What each is read as is in samples.json.
FREE_TEXT = {
    "meta": ["saw an ad in my reels", "an instagram story ad i think"],
    "creator": ["heard it on the Dog Hours podcast", "Maya's TikTok review", "a youtuber I follow"],
    "wom": ["my sister uses it", "coworker recommended", "my vet mentioned it"],
    "organic": ["searched for clean ingredients", "found you on pinterest"],
    "affiliate": ["a top 10 list article"],
    "reddit": ["a thread on r/onebag"],
    "google": ["searched best trail shoes"],
    "email": ["your newsletter"],
}

# What an order and a click are worth. margin: contribution after goods and shipping. repeat: 12-month value
# of a buyer over the first order. cpa: what the platform's average sale costs at today's spend.
# saturation: planted and never shown to the planner; the spend that reaches half the ceiling, over today's spend.
ECONOMICS = {
    "fernhollow": {"margin": 0.68, "repeat": 1.4, "cpa": {"meta": 33, "google": 31, "reddit": 21}, "saturation": {"meta": 0.6, "google": 2.2, "reddit": 3.0}},
    "kestrel": {"margin": 0.42, "repeat": 1.25, "cpa": {"meta": 35, "google": 38, "reddit": 30}, "saturation": {"meta": 2.5, "google": 0.7, "reddit": 1.6}},
    "lumen": {"margin": 0.55, "repeat": 2.4, "cpa": {"meta": 30, "google": 41, "reddit": 26}, "saturation": {"meta": 1.8, "google": 0.8, "reddit": 3.0}},
}
SAMPLE = 20            # the order ledger holds 1 in 20 orders; spend, weekly and state totals are complete
COMMISSION = 0.12      # what a partner earns on an order credited to them

TENANTS = [
    {"id": "fernhollow", "name": "Fernhollow Skincare", "plan": "Scale", "since": "2026-03-02", "seed": 11,
     "stores": [{"id": "fh-us", "name": "Fernhollow US", "domain": "fernhollow.com", "currency": "USD", "orders": 620, "aov": 64},
                {"id": "fh-uk", "name": "Fernhollow UK", "domain": "fernhollow.co.uk", "currency": "GBP", "orders": 260, "aov": 52}],
     "mix": {"meta": .27, "google": .10, "reddit": .03, "affiliate": .08, "creator": .18, "email": .10, "organic": .14, "wom": .10},
     "partners": [{"code": "MAYA20", "owner": "Maya Lin (creator)", "channel": "creator"},
                  {"code": "GLOWDAILY", "owner": "Glow Daily (creator)", "channel": "creator"},
                  {"code": "SKINLAB10", "owner": "SkinLab Reviews (affiliate)", "channel": "affiliate"},
                  {"code": "SAVE15", "owner": "DealDrop (coupon affiliate)", "channel": "affiliate", "leaks": .11}],
     "tests": [{"id": "GEO-1", "channel": "meta", "method": "Geo holdout: Meta paused in 18 of 90 DMAs for 4 weeks", "weeks": "Oct 6 - Nov 2", "noise": .02}]},
    {"id": "kestrel", "name": "Kestrel Outdoor Co.", "plan": "Growth", "since": "2026-05-18", "seed": 23,
     "stores": [{"id": "ks-us", "name": "Kestrel Outdoor", "domain": "kestreloutdoor.com", "currency": "USD", "orders": 780, "aov": 138}],
     "mix": {"meta": .13, "google": .25, "reddit": .12, "affiliate": .10, "creator": .05, "email": .12, "organic": .15, "wom": .08},
     "partners": [{"code": "TRAILJO", "owner": "Trail Jo (creator)", "channel": "creator"},
                  {"code": "GEARLAB", "owner": "GearLab Tested (affiliate)", "channel": "affiliate"},
                  {"code": "KESTREL10", "owner": "CouponNest (coupon affiliate)", "channel": "affiliate", "leaks": .10}],
     "tests": [{"id": "GEO-2", "channel": "google", "method": "Geo holdout: non-brand search off in 12 states for 3 weeks", "weeks": "Sep 22 - Oct 12", "noise": -.015},
               {"id": "LIFT-1", "channel": "reddit", "method": "Reddit conversion lift study (platform-run, randomized)", "weeks": "Oct 13 - Nov 9", "noise": .01}]},
    {"id": "lumen", "name": "Lumen Pet Nutrition", "plan": "Growth", "since": "2026-08-10", "seed": 37,
     "stores": [{"id": "lp-us", "name": "Lumen Pet", "domain": "lumenpet.com", "currency": "USD", "orders": 640, "aov": 49}],
     "mix": {"meta": .19, "google": .09, "reddit": .02, "affiliate": .06, "creator": .20, "email": .20, "organic": .12, "wom": .12},
     "partners": [{"code": "DOGHOURS", "owner": "Dog Hours (podcast)", "channel": "creator"},
                  {"code": "PAWS4", "owner": "Paws & Facts (affiliate)", "channel": "affiliate"},
                  {"code": "LUMEN20", "owner": "PetDealz (coupon affiliate)", "channel": "affiliate", "leaks": .09}],
     "tests": []},
]

USERS = {
    "dana": {"name": "Dana Okafor", "title": "Head of Growth, Fernhollow", "memberships": {"fernhollow": "owner"}},
    "sam": {"name": "Sam Reyes", "title": "Marketing analyst, Fernhollow", "memberships": {"fernhollow": "analyst"}},
    "lee": {"name": "Lee Park", "title": "Paid social manager, Fernhollow", "memberships": {"fernhollow": "viewer"}},
    "ines": {"name": "Ines Varga", "title": "Founder, Kestrel Outdoor", "memberships": {"kestrel": "owner"}},
    "theo": {"name": "Theo Marsh", "title": "Growth lead, Lumen Pet", "memberships": {"lumen": "owner"}},
    "ops": {"name": "Arbiter support", "title": "Platform operator", "memberships": {"*": "operator"}},
}

# What each role may do, inside its own tenant. The operator works across tenants but can't approve.
PERMISSIONS = {
    "read": ["owner", "analyst", "viewer", "operator"],
    "proposal.approve": ["owner", "analyst"],
    "proposal.reject": ["owner", "analyst"],
    "config.revert": ["owner"],
    "connector.manage": ["owner", "operator"],
    "store.onboard": ["owner", "operator"],
    "member.manage": ["owner"],
    "job.retry": ["owner", "operator"],
    "learn.run": ["owner", "analyst", "operator"],
    "case.open": ["owner", "analyst", "viewer"],
    "case.rule": ["owner", "analyst"],
    "plan.approve": ["owner"],
    "payout.close": ["owner"],
    "test.start": ["owner", "analyst"],
    "test.accept": ["owner", "analyst"],
}
